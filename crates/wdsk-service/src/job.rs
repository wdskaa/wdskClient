use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;

use tokio::process::{Child, Command};
use windows::core::s;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
use windows::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};

/// RAII wrapper around a Windows Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
/// Dropping the `JobObject` terminates all processes in the job and closes the handle,
/// guaranteeing zero orphan child processes even if `wdsk-service` crashes or is killed.
pub struct JobObject {
    handle: HANDLE,
}

// SAFETY: A Windows Job Object HANDLE is safe to send/share across threads;
// all kernel operations on it are thread-safe.
unsafe impl Send for JobObject {}
unsafe impl Sync for JobObject {}

impl JobObject {
    pub fn new() -> std::io::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(None, None).map_err(win_err_to_io)?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            if let Err(err) = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) {
                let _ = CloseHandle(handle);
                return Err(win_err_to_io(err));
            }
            Ok(Self { handle })
        }
    }

    /// Assigns an existing process handle to this Job Object.
    pub fn assign_process(&self, process_handle: HANDLE) -> std::io::Result<()> {
        unsafe { AssignProcessToJobObject(self.handle, process_handle).map_err(win_err_to_io) }
    }

    /// Explicitly terminates all processes inside this job with `exit_code`.
    pub fn terminate(&self, exit_code: u32) {
        unsafe {
            let _ = TerminateJobObject(self.handle, exit_code);
        }
    }

    /// Spawns a child process suspended (`CREATE_NO_WINDOW | CREATE_SUSPENDED`),
    /// assigns it to this `JobObject` BEFORE it executes a single user-mode instruction,
    /// and then resumes it via `ntdll.dll!NtResumeProcess`.
    /// Eliminates the race window where a child could escape the job on crash.
    pub fn spawn_child<I, S>(
        &self,
        exe_path: &Path,
        args: I,
        cwd: Option<&Path>,
        envs: &[(&str, &str)],
        pipe_stdio: bool,
    ) -> std::io::Result<Child>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut cmd = Command::new(exe_path);
        cmd.args(args);
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
        for (k, v) in envs {
            cmd.env(k, v);
        }
        if pipe_stdio {
            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
        }
        cmd.creation_flags(CREATE_NO_WINDOW.0 | CREATE_SUSPENDED.0);

        let mut child = cmd.spawn()?;
        let raw = child.raw_handle().ok_or_else(|| {
            std::io::Error::other("spawned child process has no raw Win32 handle")
        })?;
        let proc_handle = HANDLE(raw);

        if let Err(err) = self.assign_process(proc_handle) {
            let _ = child.start_kill();
            return Err(err);
        }

        if let Err(err) = resume_process(proc_handle) {
            let _ = child.start_kill();
            return Err(err);
        }

        Ok(child)
    }
}

impl Drop for JobObject {
    fn drop(&mut self) {
        unsafe {
            let _ = TerminateJobObject(self.handle, 1);
            let _ = CloseHandle(self.handle);
        }
    }
}

type NtResumeProcessFn = unsafe extern "system" fn(HANDLE) -> i32;

fn resume_process(process_handle: HANDLE) -> std::io::Result<()> {
    unsafe {
        let ntdll = GetModuleHandleA(s!("ntdll.dll")).map_err(win_err_to_io)?;
        let proc_addr = GetProcAddress(ntdll, s!("NtResumeProcess")).ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "NtResumeProcess not found in ntdll.dll",
            )
        })?;
        let func: NtResumeProcessFn = std::mem::transmute(proc_addr);
        let status = func(process_handle);
        if status < 0 {
            return Err(std::io::Error::other(format!(
                "NtResumeProcess failed with NTSTATUS 0x{:08X}",
                status as u32
            )));
        }
        Ok(())
    }
}

fn win_err_to_io(err: windows::core::Error) -> std::io::Error {
    std::io::Error::other(err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn job_object_kills_child_on_drop() {
        let job = JobObject::new().expect("CreateJobObjectW must succeed");
        let cmd_exe = Path::new(r"C:\Windows\System32\timeout.exe");
        if !cmd_exe.exists() {
            return;
        }
        // Spawn a short-lived harmless utility suspended -> assigned -> resumed
        let mut child = job
            .spawn_child(
                Path::new(r"C:\Windows\System32\ping.exe"),
                ["-n", "20", "127.0.0.1"],
                None,
                &[],
                false,
            )
            .expect("spawn_child must succeed");

        assert!(child.try_wait().unwrap().is_none());
        drop(job);

        // Child must exit almost immediately once JobObject is dropped
        let status = tokio::time::timeout(std::time::Duration::from_secs(3), child.wait())
            .await
            .expect("child must terminate when JobObject drops")
            .expect("wait must succeed");
        assert!(!status.success());
    }
}
