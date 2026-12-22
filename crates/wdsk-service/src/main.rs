use tracing_subscriber::EnvFilter;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let is_console = args.iter().any(|a| a == "--console");

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(is_console)
        .try_init();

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
