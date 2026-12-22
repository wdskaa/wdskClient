fn main() {
    #[cfg(windows)]
    {
        let mut res = winres::WindowsResource::new();
        res.set("ProductName", "wdskClient")
            .set("FileDescription", "wdskClient Privileged Core Service")
            .set("CompanyName", "wdsk")
            .set("LegalCopyright", "MIT License")
            .set("InternalName", "wdsk-service")
            .set("OriginalFilename", "wdsk-service.exe")
            .set("ProductVersion", "3.0.0")
            .set("FileVersion", "3.0.0");

        let icon_path = std::path::Path::new("../../resources/icons/app.ico");
        if icon_path.exists() {
            if let Some(p) = icon_path.to_str() {
                res.set_icon(p);
            }
        }
        if let Err(err) = res.compile() {
            println!("cargo:warning=winres compile failed: {err}");
        }
    }
}
