use crate::{
    error::{CommandError, CommandResult},
    filesystem::{
        ensure_no_unsafe_link_chain, hash_bytes, hash_existing_file, read_file_bounded,
        validate_content_hash, validate_project_bytes, write_project_file_atomically,
    },
    model::{
        ConflictPolicy, NativeRecoveryCandidate, NativeRecoveryReadResult,
        NativeRecoveryWriteResult, NativeWriteRecoveryInput, MAX_DISPLAY_NAME_BYTES,
        MAX_RECOVERY_ID_BYTES, MAX_RECOVERY_METADATA_BYTES,
    },
};
use serde::Serialize;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

const RECOVERY_DIRECTORY_NAME: &str = "recovery-v1";
const MAX_RECOVERY_CANDIDATES: usize = 256;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRejection {
    pub entry_name: String,
    pub code: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPage {
    pub candidates: Vec<NativeRecoveryCandidate>,
    pub rejected: Vec<RecoveryRejection>,
    pub next_cursor: Option<String>,
}

pub fn write_recovery_record(
    app_local_data_dir: &Path,
    input: NativeWriteRecoveryInput,
    id: String,
    saved_at_epoch_ms: u64,
    data_nonce: u64,
    metadata_nonce: u64,
) -> CommandResult<NativeRecoveryWriteResult> {
    validate_project_bytes(&input.bytes)?;
    validate_content_hash(&input.bundle_hash)?;
    validate_recovery_id(&id)?;
    if hash_bytes(&input.bytes) != input.bundle_hash {
        return Err(CommandError::new(
            "bundle-hash-mismatch",
            "Recovery bytes do not match the declared hash.",
        ));
    }
    validate_display_name(&input.display_name, "Recovery display name")?;
    if let Some(name) = input.source_display_name.as_deref() {
        validate_display_name(name, "Recovery source name")?;
    }
    let previous_recovery_id = input.current_recovery_id.clone();
    if let Some(current) = previous_recovery_id.as_deref() {
        validate_recovery_id(current)?;
    }
    let directory = ensure_recovery_directory(app_local_data_dir)?;
    let data_path = recovery_data_path(&directory, &id);
    let metadata_path = recovery_metadata_path(&directory, &id);
    write_project_file_atomically(
        &data_path,
        &input.bytes,
        &input.bundle_hash,
        None,
        ConflictPolicy::FailIfChanged,
        data_nonce,
    )?;
    let candidate = NativeRecoveryCandidate {
        id: id.clone(),
        display_name: input.display_name,
        source_display_name: input.source_display_name,
        bundle_hash: input.bundle_hash.clone(),
        byte_length: input.bytes.len() as u64,
        created_at_epoch_ms: saved_at_epoch_ms,
    };
    let mut metadata_bytes = serde_json::to_vec(&candidate)
        .map_err(|_| CommandError::io("recovery metadata serialization"))?;
    metadata_bytes.push(b'\n');
    // A metadata failure leaves the verified data and the previous recovery record
    // intact. The next inventory exposes the orphan instead of silently deleting it.
    write_new_metadata_file(&metadata_path, &metadata_bytes, metadata_nonce)?;
    // current_recovery_id is an explicit rotation instruction from the controller.
    // Retire it only after the new data + metadata are fully written and verified.
    // Cleanup failure is deliberately non-fatal: the new recovery remains usable and
    // the older safe record remains discoverable rather than invalidating this receipt.
    if let Some(previous) = previous_recovery_id.as_deref() {
        if previous != id {
            let _ = delete_recovery_record(app_local_data_dir, previous);
        }
    }
    Ok(NativeRecoveryWriteResult {
        id,
        bundle_hash: input.bundle_hash,
        saved_at_epoch_ms,
    })
}

pub fn list_recovery_records(
    app_local_data_dir: &Path,
    after: Option<&str>,
) -> CommandResult<RecoveryPage> {
    if let Some(cursor) = after {
        if cursor.is_empty() || cursor.len() > 1024 || cursor.contains(['/', '\\', '\0']) {
            return Err(CommandError::new(
                "invalid-recovery-cursor",
                "The recovery cursor is invalid.",
            ));
        }
    }
    let directory = recovery_directory(app_local_data_dir);
    let mut page = RecoveryPage {
        candidates: Vec::new(),
        rejected: Vec::new(),
        next_cursor: None,
    };
    if !directory
        .try_exists()
        .map_err(|_| CommandError::io("recovery inspection"))?
    {
        return Ok(page);
    }
    validate_recovery_directory(&directory)?;
    // Keep only the next bounded lexical page, irrespective of directory iteration
    // order. Capacity does not disable the review/discard workflow.
    let mut names = BTreeSet::new();
    for entry in fs::read_dir(&directory).map_err(|_| CommandError::io("recovery listing"))? {
        let entry = entry.map_err(|_| CommandError::io("recovery listing"))?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if after.is_some_and(|cursor| name.as_str() <= cursor) {
            continue;
        }
        let is_metadata = name.ends_with(".json");
        let is_orphan = name.ends_with(".imagevc")
            && !directory
                .join(format!("{}.json", name.trim_end_matches(".imagevc")))
                .try_exists()
                .unwrap_or(true);
        if !is_metadata && !is_orphan {
            continue;
        }
        names.insert(name);
        if names.len() > MAX_RECOVERY_CANDIDATES + 1 {
            names.pop_last();
        }
    }
    let has_more = names.len() > MAX_RECOVERY_CANDIDATES;
    if has_more {
        names.pop_last();
    }
    if has_more {
        page.next_cursor = names.last().cloned();
    }
    for name in names {
        if name.ends_with(".imagevc") {
            page.rejected.push(RecoveryRejection {
                entry_name: name,
                code: "recovery-orphan-retained".into(),
            });
            continue;
        }
        match read_and_verify_metadata(&directory, &directory.join(&name)) {
            Ok(candidate) => page.candidates.push(candidate),
            Err(error) => page.rejected.push(RecoveryRejection {
                entry_name: name,
                code: error.code.to_owned(),
            }),
        }
    }
    page.candidates.sort_by(|left, right| {
        right
            .created_at_epoch_ms
            .cmp(&left.created_at_epoch_ms)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(page)
}

pub fn read_recovery_record(
    app_local_data_dir: &Path,
    id: &str,
) -> CommandResult<NativeRecoveryReadResult> {
    validate_recovery_id(id)?;
    let directory = recovery_directory(app_local_data_dir);
    validate_recovery_directory(&directory)?;
    let candidate = read_and_verify_metadata(&directory, &recovery_metadata_path(&directory, id))?;
    let bytes = read_file_bounded(
        &recovery_data_path(&directory, id),
        crate::model::MAX_PROJECT_BYTES,
        true,
    )?;
    if hash_bytes(&bytes) != candidate.bundle_hash {
        return Err(CommandError::new(
            "recovery-corrupt",
            "The recovery bytes do not match their recorded hash.",
        ));
    }
    Ok(NativeRecoveryReadResult {
        bytes,
        bundle_hash: candidate.bundle_hash,
        created_at_epoch_ms: candidate.created_at_epoch_ms,
    })
}

pub fn delete_recovery_record(app_local_data_dir: &Path, id: &str) -> CommandResult<()> {
    validate_recovery_id(id)?;
    let directory = recovery_directory(app_local_data_dir);
    if !directory
        .try_exists()
        .map_err(|_| CommandError::io("recovery inspection"))?
    {
        return Ok(());
    }
    validate_recovery_directory(&directory)?;
    let metadata = recovery_metadata_path(&directory, id);
    let data = recovery_data_path(&directory, id);
    ensure_no_unsafe_link_chain(&metadata)?;
    ensure_no_unsafe_link_chain(&data)?;
    // If data deletion fails, leave discoverable metadata for the rejection ledger.
    remove_regular_file_if_present(&data, "recovery data deletion")?;
    remove_regular_file_if_present(&metadata, "recovery metadata deletion")?;
    Ok(())
}
fn ensure_recovery_directory(root: &Path) -> CommandResult<PathBuf> {
    ensure_no_unsafe_link_chain(root)?;
    fs::create_dir_all(root)
        .map_err(|_| CommandError::io("application-local directory creation"))?;
    let directory = recovery_directory(root);
    ensure_no_unsafe_link_chain(&directory)?;
    fs::create_dir_all(&directory).map_err(|_| CommandError::io("recovery directory creation"))?;
    validate_recovery_directory(&directory)?;
    fs::canonicalize(directory).map_err(|_| CommandError::io("recovery directory inspection"))
}
fn validate_recovery_directory(directory: &Path) -> CommandResult<()> {
    ensure_no_unsafe_link_chain(directory)?;
    let metadata = fs::symlink_metadata(directory)
        .map_err(|_| CommandError::io("recovery directory inspection"))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(CommandError::new(
            "unsafe-recovery-directory",
            "Recovery must use a regular application-local directory.",
        ));
    }
    Ok(())
}
fn recovery_directory(root: &Path) -> PathBuf {
    root.join(RECOVERY_DIRECTORY_NAME)
}
fn recovery_data_path(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!("{id}.imagevc"))
}
fn recovery_metadata_path(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!("{id}.json"))
}
fn validate_recovery_id(id: &str) -> CommandResult<()> {
    if id.len() == 68
        && id.len() <= MAX_RECOVERY_ID_BYTES
        && id.starts_with("rec-")
        && id[4..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(())
    } else {
        Err(CommandError::new(
            "invalid-recovery-id",
            "The recovery identifier is invalid.",
        ))
    }
}
fn validate_display_name(value: &str, label: &str) -> CommandResult<()> {
    if value.trim().is_empty() || value.len() > MAX_DISPLAY_NAME_BYTES || value.contains('\0') {
        Err(CommandError::new(
            "invalid-recovery-metadata",
            format!("{label} is outside its bounds."),
        ))
    } else {
        Ok(())
    }
}
fn read_and_verify_metadata(
    directory: &Path,
    metadata_path: &Path,
) -> CommandResult<NativeRecoveryCandidate> {
    ensure_no_unsafe_link_chain(metadata_path)?;
    let bytes = read_file_bounded(metadata_path, MAX_RECOVERY_METADATA_BYTES, true)?;
    let candidate: NativeRecoveryCandidate = serde_json::from_slice(&bytes).map_err(|_| {
        CommandError::new(
            "recovery-corrupt",
            "Recovery metadata is malformed or unsupported.",
        )
    })?;
    validate_recovery_id(&candidate.id)?;
    validate_display_name(&candidate.display_name, "Recovery display name")?;
    if let Some(name) = candidate.source_display_name.as_deref() {
        validate_display_name(name, "Recovery source name")?;
    }
    validate_content_hash(&candidate.bundle_hash)?;
    if candidate.byte_length == 0
        || candidate.byte_length > crate::model::MAX_PROJECT_BYTES
        || candidate.created_at_epoch_ms > 9_007_199_254_740_991
    {
        return Err(CommandError::new(
            "recovery-corrupt",
            "Recovery length or timestamp is invalid.",
        ));
    }
    if metadata_path.file_stem().and_then(|name| name.to_str()) != Some(candidate.id.as_str()) {
        return Err(CommandError::new(
            "recovery-corrupt",
            "The metadata identifier does not match its filename.",
        ));
    }
    let data_path = recovery_data_path(directory, &candidate.id);
    ensure_no_unsafe_link_chain(&data_path)?;
    let metadata = fs::symlink_metadata(&data_path).map_err(|_| {
        CommandError::new("recovery-incomplete", "Recovery project data is missing.")
    })?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != candidate.byte_length
    {
        return Err(CommandError::new(
            "recovery-corrupt",
            "Recovery project length is inconsistent.",
        ));
    }
    if hash_existing_file(&data_path)? != candidate.bundle_hash {
        return Err(CommandError::new(
            "recovery-corrupt",
            "Recovery project hash is inconsistent.",
        ));
    }
    Ok(candidate)
}
fn write_new_metadata_file(path: &Path, bytes: &[u8], nonce: u64) -> CommandResult<()> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_RECOVERY_METADATA_BYTES {
        return Err(CommandError::new(
            "recovery-metadata-invalid",
            "Recovery metadata exceeds its byte limit.",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| CommandError::io("recovery metadata path"))?;
    ensure_no_unsafe_link_chain(parent)?;
    if path
        .try_exists()
        .map_err(|_| CommandError::io("recovery metadata inspection"))?
    {
        return Err(CommandError::new(
            "recovery-collision",
            "Existing recovery metadata was not replaced.",
        ));
    }
    let temporary = parent.join(format!(
        ".recovery-metadata-{}-{nonce}.tmp",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| CommandError::io("recovery metadata temporary creation"))?;
    file.write_all(bytes)
        .map_err(|_| CommandError::io("recovery metadata write"))?;
    file.sync_all()
        .map_err(|_| CommandError::io("recovery metadata flush"))?;
    drop(file);
    move_new_metadata(&temporary, path)?;
    if read_file_bounded(path, MAX_RECOVERY_METADATA_BYTES, true)? != bytes {
        return Err(CommandError::new(
            "recovery-metadata-invalid",
            "Metadata did not verify. Data and metadata were retained for diagnosis.",
        ));
    }
    Ok(())
}
#[cfg(windows)]
fn move_new_metadata(source: &Path, target: &Path) -> CommandResult<()> {
    let source: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let target: Vec<u16> = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        Err(CommandError::io("non-overwriting metadata move"))
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
fn move_new_metadata(_source: &Path, _target: &Path) -> CommandResult<()> {
    Err(CommandError::new(
        "unsupported-platform",
        "Native recovery writes are currently Windows-only.",
    ))
}
fn remove_regular_file_if_present(path: &Path, operation: &'static str) -> CommandResult<()> {
    ensure_no_unsafe_link_chain(path)?;
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            fs::remove_file(path).map_err(|_| CommandError::io(operation))
        }
        Ok(_) => Err(CommandError::new(
            "unsafe-recovery-file",
            "Refused to delete a non-regular recovery entry.",
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(CommandError::io(operation)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "imagevc-recovery-{}-{}-{}",
                std::process::id(),
                crate::filesystem::current_epoch_ms().unwrap(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            if std::thread::panicking() {
                eprintln!("Retained failed native test fixture: {}", self.0.display());
                return;
            }
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn seed(root: &Path, index: u64) -> String {
        let id = format!("rec-{index:064x}");
        let directory = ensure_recovery_directory(root).unwrap();
        let bytes = b"IMAGEVC recovery";
        fs::write(recovery_data_path(&directory, &id), bytes).unwrap();
        let record = NativeRecoveryCandidate {
            id: id.clone(),
            display_name: "Project".into(),
            source_display_name: None,
            bundle_hash: hash_bytes(bytes),
            byte_length: bytes.len() as u64,
            created_at_epoch_ms: 42,
        };
        fs::write(
            recovery_metadata_path(&directory, &id),
            serde_json::to_vec(&record).unwrap(),
        )
        .unwrap();
        id
    }
    #[test]
    fn corrupt_and_orphaned_records_do_not_hide_healthy_recovery() {
        let root = TestDirectory::new();
        let healthy = seed(&root.0, 1);
        let bad = seed(&root.0, 2);
        let directory = recovery_directory(&root.0);
        fs::write(recovery_metadata_path(&directory, &bad), b"malformed").unwrap();
        fs::write(directory.join(format!("rec-{:064x}.imagevc", 3)), b"orphan").unwrap();
        let page = list_recovery_records(&root.0, None).unwrap();
        assert_eq!(page.candidates.len(), 1);
        assert_eq!(page.candidates[0].id, healthy);
        assert_eq!(page.rejected.len(), 2);
        assert!(read_recovery_record(&root.0, &bad).is_err());
        assert!(recovery_metadata_path(&directory, &bad).exists());
    }
    #[test]
    fn lists_more_than_one_page_without_disabling_recovery() {
        let root = TestDirectory::new();
        for index in 0..257 {
            seed(&root.0, index);
        }
        let first = list_recovery_records(&root.0, None).unwrap();
        assert_eq!(first.candidates.len(), 256);
        let second = list_recovery_records(&root.0, first.next_cursor.as_deref()).unwrap();
        assert_eq!(second.candidates.len(), 1);
        assert!(second.next_cursor.is_none());
        assert!(!first
            .candidates
            .iter()
            .any(|entry| entry.id == second.candidates[0].id));
    }
    #[test]
    fn tampered_recovery_fails_closed_without_deleting_evidence() {
        let root = TestDirectory::new();
        let id = seed(&root.0, 1);
        let path = recovery_data_path(&recovery_directory(&root.0), &id);
        fs::write(&path, b"tampered").unwrap();
        assert_eq!(
            read_recovery_record(&root.0, &id).unwrap_err().code,
            "recovery-corrupt"
        );
        assert!(path.exists());
    }
    #[cfg(windows)]
    #[test]
    fn rotates_only_the_explicit_previous_recovery_after_new_record_verifies() {
        let root = TestDirectory::new();
        let first_bytes = b"first recovery".to_vec();
        let first = write_recovery_record(
            &root.0,
            NativeWriteRecoveryInput {
                current_recovery_id: None,
                display_name: "Unsaved project".into(),
                source_display_name: Some("project.imagevc".into()),
                bundle_hash: hash_bytes(&first_bytes),
                bytes: first_bytes,
            },
            format!("rec-{:064x}", 11),
            42,
            11,
            12,
        )
        .unwrap();
        let unrelated = seed(&root.0, 99);

        let second_bytes = b"second recovery".to_vec();
        let second = write_recovery_record(
            &root.0,
            NativeWriteRecoveryInput {
                current_recovery_id: Some(first.id.clone()),
                display_name: "Unsaved project".into(),
                source_display_name: Some("project.imagevc".into()),
                bundle_hash: hash_bytes(&second_bytes),
                bytes: second_bytes.clone(),
            },
            format!("rec-{:064x}", 12),
            43,
            13,
            14,
        )
        .unwrap();

        let page = list_recovery_records(&root.0, None).unwrap();
        let ids = page
            .candidates
            .iter()
            .map(|candidate| candidate.id.as_str())
            .collect::<Vec<_>>();
        assert!(!ids.contains(&first.id.as_str()));
        assert!(ids.contains(&second.id.as_str()));
        assert!(ids.contains(&unrelated.as_str()));
        assert_eq!(
            read_recovery_record(&root.0, &second.id).unwrap().bytes,
            second_bytes
        );
        let directory = recovery_directory(&root.0);
        assert!(!recovery_data_path(&directory, &first.id).exists());
        assert!(!recovery_metadata_path(&directory, &first.id).exists());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "local V2 footprint evidence; requires IMAGEVC_V2_FOOTPRINT_BUNDLE"]
    fn measures_v2_recovery_footprint_for_supplied_bundle() {
        let bundle_path = std::env::var("IMAGEVC_V2_FOOTPRINT_BUNDLE")
            .expect("IMAGEVC_V2_FOOTPRINT_BUNDLE must point to the generated V2 bundle");
        let bytes = fs::read(&bundle_path).expect("read V2 footprint bundle");
        let root = TestDirectory::new();

        let first = write_recovery_record(
            &root.0,
            NativeWriteRecoveryInput {
                current_recovery_id: None,
                display_name: "V2 footprint project".into(),
                source_display_name: Some("v2-performance-master.png".into()),
                bundle_hash: hash_bytes(&bytes),
                bytes: bytes.clone(),
            },
            format!("rec-{:064x}", 21),
            100,
            21,
            22,
        )
        .unwrap();
        let second = write_recovery_record(
            &root.0,
            NativeWriteRecoveryInput {
                current_recovery_id: Some(first.id.clone()),
                display_name: "V2 footprint project".into(),
                source_display_name: Some("v2-performance-master.png".into()),
                bundle_hash: hash_bytes(&bytes),
                bytes: bytes.clone(),
            },
            format!("rec-{:064x}", 22),
            101,
            23,
            24,
        )
        .unwrap();

        let directory = recovery_directory(&root.0);
        let data_bytes = fs::metadata(recovery_data_path(&directory, &second.id))
            .unwrap()
            .len();
        let metadata_bytes = fs::metadata(recovery_metadata_path(&directory, &second.id))
            .unwrap()
            .len();
        let retained_entries = fs::read_dir(&directory).unwrap().count();
        assert_eq!(retained_entries, 2);
        assert_eq!(data_bytes, bytes.len() as u64);

        println!(
            "IMAGEVC_V2_RECOVERY_FOOTPRINT={}",
            serde_json::json!({
                "bundleBytes": bytes.len(),
                "recoveryDataBytes": data_bytes,
                "recoveryMetadataBytes": metadata_bytes,
                "settledDirtyRecoveryBytes": data_bytes + metadata_bytes,
                "retainedEntriesAfterRotation": retained_entries,
            })
        );

        delete_recovery_record(&root.0, &second.id).unwrap();
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 0);
        println!("IMAGEVC_V2_RECOVERY_CLEANUP_BYTES=0");
    }

    #[cfg(windows)]
    #[test]
    fn writes_lists_reads_and_discards_verified_recovery() {
        let root = TestDirectory::new();
        let bytes = b"IMAGEVC recovery".to_vec();
        let written = write_recovery_record(
            &root.0,
            NativeWriteRecoveryInput {
                current_recovery_id: None,
                display_name: "Unsaved project".into(),
                source_display_name: Some("project.imagevc".into()),
                bundle_hash: hash_bytes(&bytes),
                bytes: bytes.clone(),
            },
            format!("rec-{:064x}", 1),
            42,
            1,
            2,
        )
        .unwrap();
        assert_eq!(
            list_recovery_records(&root.0, None).unwrap().candidates[0].id,
            written.id
        );
        assert_eq!(
            read_recovery_record(&root.0, &written.id).unwrap().bytes,
            bytes
        );
        delete_recovery_record(&root.0, &written.id).unwrap();
        assert!(list_recovery_records(&root.0, None)
            .unwrap()
            .candidates
            .is_empty());
    }
}
