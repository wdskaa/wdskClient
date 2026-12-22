#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wdsk_client_lib::run();
}
