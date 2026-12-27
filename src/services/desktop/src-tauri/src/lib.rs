mod commands;
mod error;
mod filesystem;
mod ipc_codec;
mod model;
mod recovery;
mod state;

use commands::{
    choose_project_save_target, choose_project_to_open, delete_recovery_candidate,
    list_recovery_candidates, read_recovery_candidate, read_selected_project,
    show_project_location, write_project_atomically, write_recovery_atomically,
};
use state::DesktopState;

pub fn run() {
    tauri::Builder::default()
        .manage(DesktopState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            choose_project_to_open,
            read_selected_project,
            choose_project_save_target,
            write_project_atomically,
            list_recovery_candidates,
            read_recovery_candidate,
            write_recovery_atomically,
            delete_recovery_candidate,
            show_project_location,
        ])
        .run(tauri::generate_context!())
        .expect("ImageVC desktop runtime failed");
}
