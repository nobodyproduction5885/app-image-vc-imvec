use crate::{
    error::{CommandError, CommandResult},
    model::{ConflictPolicy, MAX_DISPLAY_NAME_BYTES, MAX_PROJECT_BYTES},
};
use sha2::{Digest, Sha256};
#[cfg(windows)]
use std::os::windows::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawHandle,
};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, GetFileInformationByHandle, MoveFileExW, ReplaceFileW,
    SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_DISPOSITION_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, MOVEFILE_WRITE_THROUGH,
};
const SHA256_PREFIX: &str = "sha256:";
const MAX_ARTIFACT_ATTEMPTS: u64 = 64;

#[derive(Debug)]
pub struct InspectedSaveTarget {
    pub path: PathBuf,
    pub exists: bool,
    pub existing_file_hash: Option<String>,
}
#[derive(Debug)]
pub struct ReadProjectFile {
    pub bytes: Vec<u8>,
    pub file_hash: String,
    pub observed_at_epoch_ms: u64,
}
#[derive(Debug)]
pub struct AtomicWriteResult {
    pub file_hash: String,
    pub saved_at_epoch_ms: u64,
}

pub fn current_epoch_ms() -> CommandResult<u64> {
    let milliseconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| {
            CommandError::new("clock-error", "The system clock is before the Unix epoch.")
        })?
        .as_millis();
    let value = u64::try_from(milliseconds).map_err(|_| CommandError::io("clock conversion"))?;
    if value > 9_007_199_254_740_991 {
        return Err(CommandError::new(
            "clock-error",
            "The timestamp exceeds the IPC safe-integer range.",
        ));
    }
    Ok(value)
}
pub fn hash_bytes(bytes: &[u8]) -> String {
    format!("{SHA256_PREFIX}{}", lowercase_hex(&Sha256::digest(bytes)))
}
pub fn validate_content_hash(value: &str) -> CommandResult<&str> {
    if value.len() == SHA256_PREFIX.len() + 64
        && value.starts_with(SHA256_PREFIX)
        && value[SHA256_PREFIX.len()..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(value)
    } else {
        Err(CommandError::new(
            "invalid-content-hash",
            "Expected a canonical lowercase SHA-256 content hash.",
        ))
    }
}
pub fn validate_project_bytes(bytes: &[u8]) -> CommandResult<()> {
    if bytes.is_empty() {
        return Err(CommandError::new(
            "empty-project",
            "ImageVC project bytes must not be empty.",
        ));
    }
    if bytes.len() as u64 > MAX_PROJECT_BYTES {
        return Err(CommandError::new(
            "project-too-large",
            "The ImageVC project exceeds the byte limit.",
        ));
    }
    Ok(())
}
pub fn normalize_open_project_path(path: PathBuf) -> CommandResult<PathBuf> {
    ensure_imagevc_extension(&path)?;
    ensure_no_unsafe_link_chain(&path)?;
    let canonical = fs::canonicalize(&path).map_err(|_| CommandError::io("project selection"))?;
    ensure_no_unsafe_link_chain(&canonical)?;
    ensure_regular(
        &fs::symlink_metadata(&canonical).map_err(|_| CommandError::io("project inspection"))?,
    )?;
    Ok(canonical)
}
pub fn normalize_save_project_path(mut path: PathBuf) -> CommandResult<PathBuf> {
    if !path.is_absolute() {
        return Err(CommandError::new(
            "invalid-project-path",
            "A native project path must be absolute.",
        ));
    }
    if path.extension().is_none() {
        path.set_extension("imagevc");
    }
    ensure_imagevc_extension(&path)?;
    let parent = path
        .parent()
        .ok_or_else(|| CommandError::io("save target inspection"))?;
    ensure_no_unsafe_link_chain(parent)?;
    let canonical_parent =
        fs::canonicalize(parent).map_err(|_| CommandError::io("save target inspection"))?;
    ensure_no_unsafe_link_chain(&canonical_parent)?;
    let metadata = fs::symlink_metadata(&canonical_parent)
        .map_err(|_| CommandError::io("parent inspection"))?;
    if !metadata.is_dir() || metadata_is_unsafe_link(&metadata) {
        return Err(CommandError::new(
            "unsafe-project-directory",
            "The project parent must be a regular directory.",
        ));
    }
    let name = path
        .file_name()
        .ok_or_else(|| CommandError::io("project name"))?;
    if name.to_string_lossy().len() > MAX_DISPLAY_NAME_BYTES {
        return Err(CommandError::new(
            "invalid-project-name",
            "The project file name is too long.",
        ));
    }
    let normalized = canonical_parent.join(name);
    ensure_no_unsafe_link_chain(&normalized)?;
    match fs::symlink_metadata(&normalized) {
        Ok(metadata) => ensure_regular(&metadata)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(CommandError::io("save target inspection")),
    }
    Ok(normalized)
}
pub fn inspect_save_target(path: PathBuf) -> CommandResult<InspectedSaveTarget> {
    let path = normalize_save_project_path(path)?;
    let existing_file_hash = hash_optional_file(&path)?;
    Ok(InspectedSaveTarget {
        path,
        exists: existing_file_hash.is_some(),
        existing_file_hash,
    })
}
pub fn read_project_file(path: &Path) -> CommandResult<ReadProjectFile> {
    let normalized = normalize_open_project_path(path.to_path_buf())?;
    let bytes = read_file_bounded(&normalized, MAX_PROJECT_BYTES, true)?;
    Ok(ReadProjectFile {
        file_hash: hash_bytes(&bytes),
        bytes,
        observed_at_epoch_ms: current_epoch_ms()?,
    })
}
pub fn write_project_file_atomically(
    path: &Path,
    bytes: &[u8],
    declared_bundle_hash: &str,
    expected_file_hash: Option<&str>,
    conflict_policy: ConflictPolicy,
    nonce: u64,
) -> CommandResult<AtomicWriteResult> {
    write_with_replacer(
        path,
        bytes,
        declared_bundle_hash,
        expected_file_hash,
        conflict_policy,
        nonce,
        replace_platform,
    )
}

// A deterministic injection seam for OS partial-failure and interference tests.
fn write_with_replacer<F>(
    path: &Path,
    bytes: &[u8],
    declared_bundle_hash: &str,
    expected_file_hash: Option<&str>,
    conflict_policy: ConflictPolicy,
    nonce: u64,
    replace: F,
) -> CommandResult<AtomicWriteResult>
where
    F: FnOnce(&Path, &Path, Option<&Path>) -> CommandResult<()>,
{
    validate_project_bytes(bytes)?;
    validate_content_hash(declared_bundle_hash)?;
    let computed_hash = hash_bytes(bytes);
    if computed_hash != declared_bundle_hash {
        return Err(CommandError::new(
            "bundle-hash-mismatch",
            "Project bytes do not match the declared hash.",
        ));
    }
    if let Some(expected) = expected_file_hash {
        validate_content_hash(expected)?;
    }
    let started_at = current_epoch_ms()?;
    let target = normalize_save_project_path(path.to_path_buf())?;
    let parent = target
        .parent()
        .ok_or_else(|| CommandError::io("parent inspection"))?;
    let directories = DirectoryGuards::acquire(parent)?;
    let mut original = open_optional_original(&target)?;
    let original_hash = original.as_mut().map(hash_handle).transpose()?;
    let original_identity = original.as_ref().map(file_identity).transpose()?;
    validate_write_expectation(&original_hash, expected_file_hash, conflict_policy)?;
    let (temporary_path, mut temporary_file) = create_unique_file(parent, &target, "tmp", nonce)?;
    let written = (|| -> CommandResult<()> {
        temporary_file
            .write_all(bytes)
            .map_err(|_| CommandError::io("temporary project write"))?;
        temporary_file
            .sync_all()
            .map_err(|_| CommandError::io("temporary project flush"))?;
        ensure_regular(
            &temporary_file
                .metadata()
                .map_err(|_| CommandError::io("temporary inspection"))?,
        )?;
        Ok(())
    })();
    drop(temporary_file);
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary_path);
        return Err(error);
    }
    if hash_existing_file(&temporary_path)? != computed_hash {
        return Err(CommandError::new(
            "temporary-hash-mismatch",
            "The temporary project did not verify; it was retained.",
        ));
    }
    directories.verify()?;
    if hash_optional_file(&target)? != original_hash
        || optional_identity(&target)? != original_identity
    {
        return Err(CommandError::new(
            "external-modification",
            "The target changed before replacement; no replacement was attempted.",
        ));
    }
    // Reserve a sibling directory atomically, instead of racing an unused backup name.
    let backup_directory = original
        .as_ref()
        .map(|_| reserve_backup_directory(parent, &target, nonce))
        .transpose()?;
    let backup_path = backup_directory
        .as_ref()
        .map(|directory| directory.join("previous.imagevc"));
    let backup_guard = backup_directory
        .as_ref()
        .map(|directory| DirectoryGuards::acquire(directory))
        .transpose()?;
    if replace(&target, &temporary_path, backup_path.as_deref()).is_err() {
        // ReplaceFileW may already have moved the original when it reports failure.
        // Restore ONLY into an absent target. Never overwrite a later external file.
        if let Some(backup) = backup_path.as_deref() {
            let _ = restore_missing_target(
                &target,
                backup,
                original_identity.as_ref(),
                original_hash.as_deref(),
            );
        }
        return Err(uncertain_save());
    }
    // ReplaceFileW is not hash-based compare-and-swap. Check the ACTUAL displaced
    // object and retain both versions if a non-cooperating process raced the rename.
    if let Some(backup) = backup_path.as_deref() {
        if optional_identity(backup)? != original_identity
            || hash_optional_file(backup)? != original_hash
        {
            return Err(uncertain_save());
        }
    }
    directories.verify()?;
    let mut final_file = open_final_for_verification(&target).map_err(|_| uncertain_save())?;
    final_file.sync_all().map_err(|_| uncertain_save())?;
    if hash_handle(&mut final_file).map_err(|_| uncertain_save())? != computed_hash {
        return Err(uncertain_save());
    }
    sync_parent_directory(parent).map_err(|_| uncertain_save())?;
    if let (Some(original), Some(backup)) = (original.as_ref(), backup_path.as_deref()) {
        // Delete the verified old object BY HANDLE, never by a raced backup filename.
        // Cleanup failure leaves an extra backup rather than turning success into loss.
        let _ = discard_verified_original(original, backup);
    }
    drop(original);
    drop(backup_guard);
    if let Some(directory) = backup_directory {
        let _ = fs::remove_dir(directory);
    }
    Ok(AtomicWriteResult {
        file_hash: computed_hash,
        saved_at_epoch_ms: current_epoch_ms().unwrap_or(started_at),
    })
}
fn uncertain_save() -> CommandError {
    CommandError::new("save-outcome-uncertain", "Save could not establish a verified final outcome. Existing target and recovery artifacts were preserved. Reopen or Save As; do not retry an overwrite automatically.")
}
fn restore_missing_target(
    target: &Path,
    backup: &Path,
    identity: Option<&FileIdentity>,
    hash: Option<&str>,
) -> CommandResult<()> {
    if target.try_exists().map_err(|_| uncertain_save())? {
        return Ok(());
    }
    if optional_identity(backup)?.as_ref() != identity
        || hash_optional_file(backup)?.as_deref() != hash
    {
        return Err(uncertain_save());
    }
    move_new_file(backup, target)?;
    if hash_optional_file(target)?.as_deref() != hash {
        return Err(uncertain_save());
    }
    Ok(())
}
pub fn read_file_bounded(
    path: &Path,
    maximum_bytes: u64,
    require_nonempty: bool,
) -> CommandResult<Vec<u8>> {
    let file = open_regular_read(path)?;
    let length = file
        .metadata()
        .map_err(|_| CommandError::io("file inspection"))?
        .len();
    if length > maximum_bytes {
        return Err(CommandError::new(
            "file-too-large",
            "File exceeds its byte limit.",
        ));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(length).unwrap_or_default());
    file.take(maximum_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| CommandError::io("file read"))?;
    if bytes.len() as u64 > maximum_bytes {
        return Err(CommandError::new(
            "file-too-large",
            "File exceeds its byte limit.",
        ));
    }
    if require_nonempty && bytes.is_empty() {
        return Err(CommandError::new("empty-project", "The file is empty."));
    }
    Ok(bytes)
}
fn hash_handle(file: &mut File) -> CommandResult<String> {
    ensure_regular(
        &file
            .metadata()
            .map_err(|_| CommandError::io("file inspection"))?,
    )?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| CommandError::io("file seek"))?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    let mut total = 0_u64;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| CommandError::io("file hashing"))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > MAX_PROJECT_BYTES {
            return Err(CommandError::new(
                "file-too-large",
                "File exceeds its byte limit.",
            ));
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!(
        "{SHA256_PREFIX}{}",
        lowercase_hex(&digest.finalize())
    ))
}
pub fn hash_existing_file(path: &Path) -> CommandResult<String> {
    hash_handle(&mut open_regular_read(path)?)
}
pub fn hash_optional_file(path: &Path) -> CommandResult<Option<String>> {
    match fs::symlink_metadata(path) {
        Ok(_) => hash_existing_file(path).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(CommandError::io("file inspection")),
    }
}
pub fn ensure_no_unsafe_link_chain(path: &Path) -> CommandResult<()> {
    for ancestor in path.ancestors() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if metadata_is_unsafe_link(&metadata) => {
                return Err(CommandError::new(
                    "unsafe-project-path",
                    "Symbolic links and reparse points are not supported.",
                ))
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(CommandError::io("project path inspection")),
        }
    }
    Ok(())
}
fn ensure_imagevc_extension(path: &Path) -> CommandResult<()> {
    if path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("imagevc"))
    {
        Ok(())
    } else {
        Err(CommandError::new(
            "invalid-project-extension",
            "ImageVC projects require the .imagevc extension.",
        ))
    }
}
fn ensure_regular(metadata: &Metadata) -> CommandResult<()> {
    if metadata.is_file() && !metadata_is_unsafe_link(metadata) {
        Ok(())
    } else {
        Err(CommandError::new(
            "unsafe-project-file",
            "The project must be a regular non-reparse-point file.",
        ))
    }
}
fn metadata_is_unsafe_link(metadata: &Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        metadata.file_attributes() & 0x0000_0400 != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}
fn open_regular_read(path: &Path) -> CommandResult<File> {
    ensure_no_unsafe_link_chain(path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    let file = options
        .open(path)
        .map_err(|_| CommandError::io("file open"))?;
    ensure_regular(
        &file
            .metadata()
            .map_err(|_| CommandError::io("file inspection"))?,
    )?;
    ensure_no_unsafe_link_chain(path)?;
    Ok(file)
}
fn open_optional_original(path: &Path) -> CommandResult<Option<File>> {
    if !path
        .try_exists()
        .map_err(|_| CommandError::io("target inspection"))?
    {
        return Ok(None);
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        // GENERIC_READ | DELETE; deny in-place writes but permit replacement/rename.
        options
            .access_mode(0x8000_0000 | 0x0001_0000)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| CommandError::new("project-busy", "The project cannot be protected from concurrent writers. Save As or close the other writer."))?;
    ensure_regular(
        &file
            .metadata()
            .map_err(|_| CommandError::io("target inspection"))?,
    )?;
    Ok(Some(file))
}
fn open_final_for_verification(path: &Path) -> CommandResult<File> {
    ensure_no_unsafe_link_chain(path)?;
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    options
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    let file = options.open(path).map_err(|_| uncertain_save())?;
    ensure_regular(&file.metadata().map_err(|_| uncertain_save())?)?;
    Ok(file)
}
#[derive(Debug, PartialEq, Eq)]
struct FileIdentity(u64, u64);
fn file_identity(file: &File) -> CommandResult<FileIdentity> {
    #[cfg(windows)]
    {
        let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
            return Err(CommandError::io("file identity"));
        }
        Ok(FileIdentity(
            information.dwVolumeSerialNumber as u64,
            ((information.nFileIndexHigh as u64) << 32) | information.nFileIndexLow as u64,
        ))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file
            .metadata()
            .map_err(|_| CommandError::io("file identity"))?;
        Ok(FileIdentity(metadata.dev(), metadata.ino()))
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = file;
        Err(CommandError::new(
            "unsupported-platform",
            "File identity is unsupported on this platform.",
        ))
    }
}
fn optional_identity(path: &Path) -> CommandResult<Option<FileIdentity>> {
    if !path
        .try_exists()
        .map_err(|_| CommandError::io("file identity"))?
    {
        return Ok(None);
    }
    file_identity(&open_regular_read(path)?).map(Some)
}
struct DirectoryGuards(Vec<(PathBuf, File, FileIdentity)>);
impl DirectoryGuards {
    fn acquire(parent: &Path) -> CommandResult<Self> {
        let mut handles = Vec::new();
        for directory in parent.ancestors().filter(|path| path.parent().is_some()) {
            ensure_no_unsafe_link_chain(directory)?;
            let mut options = OpenOptions::new();
            options.read(true);
            #[cfg(windows)]
            options
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
            let file = options
                .open(directory)
                .map_err(|_| CommandError::io("parent directory protection"))?;
            let metadata = file
                .metadata()
                .map_err(|_| CommandError::io("parent directory inspection"))?;
            if !metadata.is_dir() || metadata_is_unsafe_link(&metadata) {
                return Err(CommandError::io("parent directory inspection"));
            }
            let identity = file_identity(&file)?;
            handles.push((directory.to_path_buf(), file, identity));
        }
        Ok(Self(handles))
    }
    fn verify(&self) -> CommandResult<()> {
        for (path, held, expected) in &self.0 {
            ensure_no_unsafe_link_chain(path)?;
            let mut options = OpenOptions::new();
            options.read(true);
            #[cfg(windows)]
            options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
            let current = options
                .open(path)
                .map_err(|_| CommandError::io("parent identity verification"))?;
            if file_identity(&current)? != *expected || file_identity(held)? != *expected {
                return Err(CommandError::new(
                    "parent-changed",
                    "The parent directory object changed.",
                ));
            }
        }
        Ok(())
    }
}
fn validate_write_expectation(
    actual: &Option<String>,
    expected: Option<&str>,
    policy: ConflictPolicy,
) -> CommandResult<()> {
    match (actual.as_deref(), expected) {
        (None, None) if policy == ConflictPolicy::FailIfChanged => Ok(()),
        (Some(actual), Some(expected)) if actual == expected => Ok(()),
        (Some(_), None) => Err(CommandError::new(
            "target-exists",
            "The destination exists without confirmed replacement.",
        )),
        (None, None) => Err(CommandError::new(
            "replacement-precondition",
            "Confirmed replacement requires an existing file.",
        )),
        _ => Err(CommandError::new(
            "external-modification",
            "The expected project changed or disappeared. No replacement was attempted.",
        )),
    }
}
fn create_unique_file(
    parent: &Path,
    target: &Path,
    kind: &str,
    nonce: u64,
) -> CommandResult<(PathBuf, File)> {
    for attempt in 0..MAX_ARTIFACT_ATTEMPTS {
        let candidate = artifact_path(parent, target, kind, nonce.saturating_add(attempt));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        match options.open(&candidate) {
            Ok(file) => return Ok((candidate, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(CommandError::io("temporary file creation")),
        }
    }
    Err(CommandError::new(
        "temporary-name-exhausted",
        "Could not reserve a temporary file.",
    ))
}
fn reserve_backup_directory(parent: &Path, target: &Path, nonce: u64) -> CommandResult<PathBuf> {
    for attempt in 0..MAX_ARTIFACT_ATTEMPTS {
        let path = artifact_path(parent, target, "backup", nonce.saturating_add(attempt));
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(CommandError::io("backup directory reservation")),
        }
    }
    Err(CommandError::new(
        "temporary-name-exhausted",
        "Could not reserve a backup directory.",
    ))
}
fn artifact_path(parent: &Path, target: &Path, kind: &str, nonce: u64) -> PathBuf {
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    parent.join(format!(
        ".{name}.imagevc-{kind}-{}-{nonce}",
        std::process::id()
    ))
}
#[cfg(windows)]
fn replace_platform(target: &Path, temporary: &Path, backup: Option<&Path>) -> CommandResult<()> {
    if let Some(backup) = backup {
        // REPLACEFILE_WRITE_THROUGH is unsupported. Actual handles are flushed before
        // and after replacement; this is not a promise of universal power-loss durability.
        let result = unsafe {
            ReplaceFileW(
                wide_path(target).as_ptr(),
                wide_path(temporary).as_ptr(),
                wide_path(backup).as_ptr(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        };
        if result == 0 {
            return Err(CommandError::io("atomic project replacement"));
        }
        Ok(())
    } else {
        move_new_file(temporary, target)
    }
}
#[cfg(not(windows))]
fn replace_platform(
    _target: &Path,
    _temporary: &Path,
    _backup: Option<&Path>,
) -> CommandResult<()> {
    Err(CommandError::new(
        "unsupported-platform",
        "Native project writes are currently Windows-only.",
    ))
}
#[cfg(windows)]
fn move_new_file(source: &Path, target: &Path) -> CommandResult<()> {
    let result = unsafe {
        MoveFileExW(
            wide_path(source).as_ptr(),
            wide_path(target).as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(CommandError::io("non-overwriting project move"))
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
fn move_new_file(_source: &Path, _target: &Path) -> CommandResult<()> {
    Err(CommandError::new(
        "unsupported-platform",
        "Native project moves are currently Windows-only.",
    ))
}
#[cfg(windows)]
fn discard_verified_original(original: &File, _backup: &Path) -> CommandResult<()> {
    let information = FILE_DISPOSITION_INFO { DeleteFile: true };
    let result = unsafe {
        SetFileInformationByHandle(
            original.as_raw_handle(),
            FileDispositionInfo,
            (&information as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if result == 0 {
        Err(CommandError::io("verified backup cleanup"))
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
fn discard_verified_original(_original: &File, _backup: &Path) -> CommandResult<()> {
    Ok(())
}
#[cfg(windows)]
fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}
fn sync_parent_directory(parent: &Path) -> CommandResult<()> {
    #[cfg(unix)]
    File::open(parent)
        .and_then(|file| file.sync_all())
        .map_err(|_| CommandError::io("parent flush"))?;
    #[cfg(not(unix))]
    let _ = parent;
    Ok(())
}
fn lowercase_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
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
                "imagevc-write-{}-{}-{}",
                std::process::id(),
                current_epoch_ms().unwrap(),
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
    #[test]
    fn read_project_rejects_wrong_extensions_and_returns_exact_bytes() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        fs::write(&target, b"IMAGEVC").unwrap();
        let read = read_project_file(&target).unwrap();
        assert_eq!(read.bytes, b"IMAGEVC");
        assert_eq!(read.file_hash, hash_bytes(b"IMAGEVC"));
        let wrong = root.0.join("project.json");
        fs::write(&wrong, b"{}").unwrap();
        assert_eq!(
            read_project_file(&wrong).unwrap_err().code,
            "invalid-project-extension"
        );
    }
    #[test]
    fn declared_bundle_hash_mismatch_never_creates_a_target() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        assert_eq!(
            write_project_file_atomically(
                &target,
                b"actual",
                &hash_bytes(b"different"),
                None,
                ConflictPolicy::FailIfChanged,
                1
            )
            .unwrap_err()
            .code,
            "bundle-hash-mismatch"
        );
        assert!(!target.exists());
    }
    #[test]
    fn external_modification_preserves_existing_bytes() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        fs::write(&target, b"external").unwrap();
        assert_eq!(
            write_project_file_atomically(
                &target,
                b"new",
                &hash_bytes(b"new"),
                Some(&hash_bytes(b"old")),
                ConflictPolicy::FailIfChanged,
                1
            )
            .unwrap_err()
            .code,
            "external-modification"
        );
        assert_eq!(fs::read(target).unwrap(), b"external");
    }
    #[cfg(windows)]
    #[test]
    fn intervening_external_writer_rejects_stale_confirmed_replacement() {
        // Exercise the real native filesystem writer without a controller,
        // WebView observer, native dialog, or user-owned project.
        let root = TestDirectory::new();
        let target = root.0.join("three-version-race.imagevc");
        let persisted_c = b"persisted project version C";
        let observed_b = b"observed external project version B";
        let intervening_a = b"intervening external project version A";
        let proposed_d = b"uncommitted replacement version D";

        let hash_c = hash_bytes(persisted_c);
        let hash_b = hash_bytes(observed_b);
        let hash_a = hash_bytes(intervening_a);
        assert_ne!(hash_c, hash_b);
        assert_ne!(hash_c, hash_a);
        assert_ne!(hash_b, hash_a);

        fs::write(&target, persisted_c).unwrap();
        fs::write(&target, observed_b).unwrap();
        let hash_approved_at_confirmation = hash_existing_file(&target).unwrap();
        assert_eq!(hash_approved_at_confirmation, hash_b);

        // The second external writer changes the target after the observed
        // decision but before the native writer receives the expected hash.
        fs::write(&target, intervening_a).unwrap();
        let rejected = write_project_file_atomically(
            &target,
            proposed_d,
            &hash_bytes(proposed_d),
            Some(&hash_approved_at_confirmation),
            ConflictPolicy::ReplaceAfterConfirmation,
            1,
        )
        .unwrap_err();

        assert_eq!(rejected.code, "external-modification");
        assert_eq!(hash_existing_file(&target).unwrap(), hash_a);
        assert_eq!(fs::read(&target).unwrap(), intervening_a);
        // The expectation gate must refuse before creating any temp or backup.
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
        println!("IMAGEVC_NATIVE_BACKEND_STALE_REPLACEMENT=REJECTED_EXTERNAL_PRESERVED");
    }

    #[cfg(windows)]
    #[test]
    fn creates_then_replaces_a_project_with_exact_hashes() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        write_project_file_atomically(
            &target,
            b"first",
            &hash_bytes(b"first"),
            None,
            ConflictPolicy::FailIfChanged,
            1,
        )
        .unwrap();
        let saved = write_project_file_atomically(
            &target,
            b"second",
            &hash_bytes(b"second"),
            Some(&hash_bytes(b"first")),
            ConflictPolicy::FailIfChanged,
            2,
        )
        .unwrap();
        assert_eq!(saved.file_hash, hash_bytes(b"second"));
        assert_eq!(fs::read(target).unwrap(), b"second");
    }
    #[cfg(windows)]
    #[test]
    fn partial_replacement_failure_restores_only_an_absent_target() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        fs::write(&target, b"original").unwrap();
        let failed = write_with_replacer(
            &target,
            b"new",
            &hash_bytes(b"new"),
            Some(&hash_bytes(b"original")),
            ConflictPolicy::FailIfChanged,
            1,
            |target, _temporary, backup| {
                fs::rename(target, backup.unwrap()).unwrap();
                Err(CommandError::io("injected partial failure"))
            },
        );
        assert_eq!(failed.unwrap_err().code, "save-outcome-uncertain");
        assert_eq!(fs::read(target).unwrap(), b"original");
    }
    #[cfg(windows)]
    #[test]
    fn partial_failure_never_rolls_back_over_a_later_external_target() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        fs::write(&target, b"original").unwrap();
        let failed = write_with_replacer(
            &target,
            b"new",
            &hash_bytes(b"new"),
            Some(&hash_bytes(b"original")),
            ConflictPolicy::FailIfChanged,
            1,
            |target, _temporary, backup| {
                fs::rename(target, backup.unwrap()).unwrap();
                fs::write(target, b"later external edit").unwrap();
                Err(CommandError::io("injected partial failure"))
            },
        );
        assert!(failed.is_err());
        assert_eq!(fs::read(&target).unwrap(), b"later external edit");
        assert!(fs::read_dir(&root.0).unwrap().any(|entry| fs::read(
            entry.unwrap().path().join("previous.imagevc")
        )
        .is_ok_and(|bytes| bytes == b"original")));
    }
    #[cfg(windows)]
    #[test]
    fn last_interval_rename_race_retains_the_actual_displaced_file() {
        let root = TestDirectory::new();
        let target = root.0.join("project.imagevc");
        fs::write(&target, b"original").unwrap();
        let failed = write_with_replacer(
            &target,
            b"new",
            &hash_bytes(b"new"),
            Some(&hash_bytes(b"original")),
            ConflictPolicy::FailIfChanged,
            1,
            |target, temporary, backup| {
                // Rename rather than delete-pending: an open Windows handle can prevent
                // recreation of a just-deleted name even when deletion was permitted.
                fs::rename(target, target.with_extension("external-old")).unwrap();
                fs::write(target, b"racing replacement").unwrap();
                replace_platform(target, temporary, backup)
            },
        );
        assert_eq!(failed.unwrap_err().code, "save-outcome-uncertain");
        assert!(fs::read_dir(&root.0).unwrap().any(|entry| fs::read(
            entry.unwrap().path().join("previous.imagevc")
        )
        .is_ok_and(|bytes| bytes == b"racing replacement")));
    }
}
