use windows::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_DevNode_Status, SetupDiCallClassInstaller, SetupDiDestroyDeviceInfoList,
    SetupDiEnumDeviceInfo, SetupDiGetClassDevsW, SetupDiGetDeviceInstanceIdW, CR_NO_SUCH_DEVNODE,
    CR_SUCCESS, DIF_REMOVE, DIGCF_ALLCLASSES, DN_STARTED, GUID_DEVCLASS_NET, SP_DEVINFO_DATA,
};

/// Removes orphaned / non-present ("Unknown") Wintun PnP devices (`SWD\WINTUN\*`)
/// left behind when Windows terminates `sing-box` without `WintunCloseAdapter`.
/// Never touches active (`DN_STARTED`) network adapters.
pub fn cleanup_ghost_wintun_adapters() -> u32 {
    unsafe {
        let dev_info = match SetupDiGetClassDevsW(
            Some(&GUID_DEVCLASS_NET),
            None,
            None,
            DIGCF_ALLCLASSES,
        ) {
            Ok(h) => h,
            Err(_) => return 0,
        };

        struct DevInfoGuard(windows::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO);
        impl Drop for DevInfoGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = SetupDiDestroyDeviceInfoList(self.0);
                }
            }
        }
        let _guard = DevInfoGuard(dev_info);

        let mut removed = 0u32;
        let mut idx = 0u32;
        let mut id_buf = [0u16; 512];

        loop {
            let mut dev_data = SP_DEVINFO_DATA {
                cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiEnumDeviceInfo(dev_info, idx, &mut dev_data).is_err() {
                break;
            }
            idx += 1;

            let mut required = 0u32;
            if SetupDiGetDeviceInstanceIdW(
                dev_info,
                &dev_data,
                Some(&mut id_buf),
                Some(&mut required),
            )
            .is_err()
            {
                continue;
            }

            let len = id_buf.iter().position(|&c| c == 0).unwrap_or(id_buf.len());
            let instance_id = String::from_utf16_lossy(&id_buf[..len]);
            if !instance_id
                .to_ascii_uppercase()
                .starts_with(r"SWD\WINTUN\")
            {
                continue;
            }

            let mut status = windows::Win32::Devices::DeviceAndDriverInstallation::CM_DEVNODE_STATUS_FLAGS(0);
            let mut problem = windows::Win32::Devices::DeviceAndDriverInstallation::CM_PROB(0);
            let cr = CM_Get_DevNode_Status(&mut status, &mut problem, dev_data.DevInst, 0);

            // Ghost/disconnected devices either return CR_NO_SUCH_DEVNODE or lack DN_STARTED
            let is_ghost =
                cr == CR_NO_SUCH_DEVNODE || (cr == CR_SUCCESS && (status.0 & DN_STARTED.0) == 0);
            if !is_ghost {
                continue;
            }

            if SetupDiCallClassInstaller(DIF_REMOVE, dev_info, Some(&dev_data)).is_ok() {
                removed += 1;
            }
        }

        removed
    }
}
