use crate::{
    error::{CommandError, CommandResult},
    filesystem::{
        inspect_save_target, normalize_open_project_path, read_project_file,
        write_project_file_atomically,
    },
    ipc_codec::{binary_project_response, decode_write},
    model::{
        NativeLocation, NativeRecoveryWriteResult, NativeSaveResult, NativeSaveTarget,
        NativeWriteProjectInput, NativeWriteRecoveryInput, MAX_DISPLAY_NAME_BYTES,
    },
    recovery::{
        delete_recovery_record, list_recovery_records, read_recovery_record, write_recovery_record,
        RecoveryPage,
    },
    state::DesktopState,
};
use std::path::{Path, PathBuf};
use tauri::{
    ipc::{Request, Response},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::DialogExt;

async fn run_blocking<T, F>(operation: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> CommandResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|_| CommandError::join())?
}
fn app_local_data_directory(app: &AppHandle) -> CommandResult<PathBuf> {
    app.path().app_local_data_dir().map_err(|_| {
        CommandError::new(
            "application-data-unavailable",
            "Cannot resolve application-local recovery storage.",
        )
    })
}
fn validated_suggested_name(value: String) -> CommandResult<String> {
    let mut name = value.trim().to_owned();
    if name.is_empty() || name.contains(['\0', '/', '\\']) {
        return Err(CommandError::new(
            "invalid-project-name",
            "The suggested project file name is invalid.",
        ));
    }
    match Path::new(&name)
        .extension()
        .and_then(|value| value.to_str())
    {
        None => name.push_str(".imagevc"),
        Some(extension) if extension.eq_ignore_ascii_case("imagevc") => {}
        Some(_) => {
            return Err(CommandError::new(
                "invalid-project-extension",
                "Use the .imagevc extension.",
            ))
        }
    }
    if name.len() > MAX_DISPLAY_NAME_BYTES {
        return Err(CommandError::new(
            "invalid-project-name",
            "The complete suggested file name is too long.",
        ));
    }
    Ok(name)
}
#[tauri::command]
pub async fn choose_project_to_open(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> CommandResult<Option<NativeLocation>> {
    let selected = run_blocking(move || {
        app.dialog()
            .file()
            .add_filter("ImageVC project", &["imagevc"])
            .blocking_pick_file()
            .map(|selection| {
                selection
                    .into_path()
                    .map_err(|_| CommandError::io("native file selection"))
                    .and_then(normalize_open_project_path)
            })
            .transpose()
    })
    .await?;
    selected
        .map(|path| state.register_location(path))
        .transpose()
}
#[tauri::command]
pub async fn choose_project_save_target(
    app: AppHandle,
    state: State<'_, DesktopState>,
    suggested_name: String,
) -> CommandResult<Option<NativeSaveTarget>> {
    let name = validated_suggested_name(suggested_name)?;
    let selected = run_blocking(move || {
        app.dialog()
            .file()
            .add_filter("ImageVC project", &["imagevc"])
            .set_file_name(name)
            .blocking_save_file()
            .map(|selection| {
                selection
                    .into_path()
                    .map_err(|_| CommandError::io("native save selection"))
                    .and_then(inspect_save_target)
            })
            .transpose()
    })
    .await?;
    selected
        .map(|target| {
            Ok(NativeSaveTarget {
                location: state.register_location(target.path)?,
                exists: target.exists,
                existing_file_hash: target.existing_file_hash,
            })
        })
        .transpose()
}
#[tauri::command]
pub async fn read_selected_project(
    state: State<'_, DesktopState>,
    location_token: String,
) -> CommandResult<Response> {
    let path = state.resolve_location(&location_token)?;
    let lock = state.filesystem_lock();
    let read = run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        read_project_file(&path)
    })
    .await?;
    binary_project_response(read.bytes, &read.file_hash, read.observed_at_epoch_ms)
}
#[tauri::command]
pub async fn write_project_atomically(
    state: State<'_, DesktopState>,
    request: Request<'_>,
) -> CommandResult<NativeSaveResult> {
    let (mut input, bytes): (NativeWriteProjectInput, Vec<u8>) = decode_write(&request)?;
    input.bytes = bytes;
    let path = state.resolve_location(&input.location_token)?;
    let location = state.register_location(path.clone())?;
    let nonce = state.next_nonce();
    let lock = state.filesystem_lock();
    let write = run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        write_project_file_atomically(
            &path,
            &input.bytes,
            &input.bundle_hash,
            input.expected_file_hash.as_deref(),
            input.conflict_policy,
            nonce,
        )
    })
    .await?;
    Ok(NativeSaveResult {
        location,
        file_hash: write.file_hash,
        saved_at_epoch_ms: write.saved_at_epoch_ms,
    })
}
#[tauri::command]
pub async fn list_recovery_candidates(
    app: AppHandle,
    state: State<'_, DesktopState>,
    cursor: Option<String>,
) -> CommandResult<RecoveryPage> {
    let root = app_local_data_directory(&app)?;
    let lock = state.filesystem_lock();
    run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        list_recovery_records(&root, cursor.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn read_recovery_candidate(
    app: AppHandle,
    state: State<'_, DesktopState>,
    id: String,
) -> CommandResult<Response> {
    let root = app_local_data_directory(&app)?;
    let lock = state.filesystem_lock();
    let read = run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        read_recovery_record(&root, &id)
    })
    .await?;
    binary_project_response(read.bytes, &read.bundle_hash, read.created_at_epoch_ms)
}
#[tauri::command]
pub async fn write_recovery_atomically(
    app: AppHandle,
    state: State<'_, DesktopState>,
    request: Request<'_>,
) -> CommandResult<NativeRecoveryWriteResult> {
    let (mut input, bytes): (NativeWriteRecoveryInput, Vec<u8>) = decode_write(&request)?;
    input.bytes = bytes;
    let root = app_local_data_directory(&app)?;
    let saved_at = crate::filesystem::current_epoch_ms()?;
    let id = state.recovery_id(&input.bundle_hash, saved_at);
    let data_nonce = state.next_nonce();
    let metadata_nonce = state.next_nonce();
    let lock = state.filesystem_lock();
    run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        write_recovery_record(&root, input, id, saved_at, data_nonce, metadata_nonce)
    })
    .await
}
#[tauri::command]
pub async fn delete_recovery_candidate(
    app: AppHandle,
    state: State<'_, DesktopState>,
    id: String,
) -> CommandResult<()> {
    let root = app_local_data_directory(&app)?;
    let lock = state.filesystem_lock();
    run_blocking(move || {
        let _guard = lock.lock().map_err(|_| CommandError::internal_state())?;
        delete_recovery_record(&root, &id)
    })
    .await
}
#[tauri::command]
pub async fn show_project_location(
    state: State<'_, DesktopState>,
    location_token: String,
) -> CommandResult<()> {
    let path = state.resolve_location(&location_token)?;
    run_blocking(move || show_project_in_native_file_manager(&path)).await
}
#[cfg(windows)]
fn show_project_in_native_file_manager(path: &Path) -> CommandResult<()> {
    use std::{ffi::OsString, process::Command};
    crate::filesystem::ensure_no_unsafe_link_chain(path)?;
    let mut argument = OsString::from("/select,");
    argument.push(path.as_os_str());
    Command::new("explorer.exe")
        .arg(argument)
        .spawn()
        .map_err(|_| CommandError::io("project location display"))?;
    Ok(())
}
#[cfg(not(windows))]
fn show_project_in_native_file_manager(_path: &Path) -> CommandResult<()> {
    Err(CommandError::new(
        "unsupported-platform",
        "Show Location is Windows-only.",
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggested_names_are_bounded_to_one_imagevc_file() {
        assert_eq!(
            validated_suggested_name("example".into()).unwrap(),
            "example.imagevc"
        );
        assert_eq!(
            validated_suggested_name("Example.IMAGEVC".into()).unwrap(),
            "Example.IMAGEVC"
        );
        assert_eq!(
            validated_suggested_name("../escape.imagevc".into())
                .unwrap_err()
                .code,
            "invalid-project-name"
        );
        assert_eq!(
            validated_suggested_name("example.json".into())
                .unwrap_err()
                .code,
            "invalid-project-extension"
        );
        assert!(validated_suggested_name("x".repeat(MAX_DISPLAY_NAME_BYTES)).is_err());
    }
}
