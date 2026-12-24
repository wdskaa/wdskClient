use tracing_subscriber::EnvFilter;
use wdsk_protocol::logging::{
    install_panic_hook, DualMakeWriter, RotatingFileWriter, DEFAULT_MAX_BACKUPS,
    DEFAULT_MAX_LOG_BYTES,
};
use wdsk_service::runtime_fs::{default_runtime_dir, prepare_secure_dir};

fn init_service_logging(is_console: bool) {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let logs_dir = default_runtime_dir().join("logs");
    let restrict_acl = !is_console;

    let writer_res = prepare_secure_dir(&logs_dir, restrict_acl).and_then(|()| {
        RotatingFileWriter::open(
            logs_dir.join("service.log"),
            DEFAULT_MAX_LOG_BYTES,
            DEFAULT_MAX_BACKUPS,
        )
    });

    match writer_res {
        Ok(file_writer) => {
            install_panic_hook(file_writer.clone(), "wdsk-service");
            let make_writer = DualMakeWriter::new(file_writer, is_console);
            let _ = tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(false)
                .with_writer(make_writer)
                .try_init();
        }
        Err(err) => {
            eprintln!("wdsk-service: file logging unavailable ({err}), falling back to stderr");
            let _ = tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(is_console)
                .try_init();
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let is_console = args.iter().any(|a| a == "--console");

    init_service_logging(is_console);

    if is_console {
        let pipe_override = args
            .windows(2)
            .find(|w| w[0] == "--pipe")
            .map(|w| w[1].clone());
        if let Err(err) = wdsk_service::service::run_in_console(pipe_override) {
            eprintln!("wdsk-service console error: {err}");
            std::process::exit(1);
        }
    } else if let Err(err) = wdsk_service::service::run_as_windows_service() {
        eprintln!("Failed to start Windows service (pass --console for interactive mode): {err}");
        std::process::exit(1);
    }
}
