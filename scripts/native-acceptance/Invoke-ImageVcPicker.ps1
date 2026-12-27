#Requires -Version 7.4
# NW-ScriptId: ps-20261106-imagevc-native-picker
# NW-Revision: 0
# Task-owned Windows file-picker driver. Never sends global keyboard input.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Open','Save','Close')][string]$Action,
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ProcessId,
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][datetime]$StartedAfterUtc,
    [Parameter(Mandatory)][string]$OwnedDirectory,
    [Parameter(Mandatory)][string]$ExpectedTitle,
    [Parameter()][string]$FilePath,
    [Parameter()][ValidateRange(1,120)][int]$TimeoutSeconds = 35
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

if (-not $IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4' -or
    -not [Environment]::UserInteractive) {
    throw 'INTERACTIVE_WINDOWS_POWERSHELL7_REQUIRED'
}
if (-not [IO.Path]::IsPathFullyQualified($Executable) -or
    -not [IO.Path]::IsPathFullyQualified($OwnedDirectory)) {
    throw 'ABSOLUTE_PATHS_REQUIRED'
}
$directory = (Get-Item -LiteralPath $OwnedDirectory -Force -ErrorAction Stop)
if (-not $directory.PSIsContainer -or
    ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'OWNED_DIRECTORY_UNSAFE'
}
if ($Action -ne 'Close') {
    if (-not $FilePath -or -not [IO.Path]::IsPathFullyQualified($FilePath) -or
        [IO.Path]::GetExtension($FilePath) -ine '.imagevc' -or
        [IO.Path]::GetFullPath([IO.Path]::GetDirectoryName($FilePath)) -ine $directory.FullName) {
        throw 'FILE_NOT_IN_OWNED_DIRECTORY'
    }
    if ($Action -eq 'Save' -and (Test-Path -LiteralPath $FilePath)) {
        throw 'SAVE_TARGET_EXISTS_NO_OVERWRITE'
    }
    if ($Action -eq 'Open') {
        $file = Get-Item -LiteralPath $FilePath -Force -ErrorAction Stop
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'OPEN_INPUT_UNSAFE'
        }
    }
}

$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId"
if ($null -eq $processInfo -or
    $processInfo.ExecutablePath -ine $Executable -or
    ([datetime]$processInfo.CreationDate).ToUniversalTime() -lt $StartedAfterUtc.ToUniversalTime().AddSeconds(-5) -or
    ([datetime]$processInfo.CreationDate).ToUniversalTime() -gt [datetime]::UtcNow.AddSeconds(5)) {
    throw 'APP_PROCESS_IDENTITY_MISMATCH'
}
$app = Get-Process -Id $ProcessId -ErrorAction Stop
if ($app.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId) {
    throw 'APP_PROCESS_SESSION_MISMATCH'
}
if ($Action -eq 'Close') {
    $app.Refresh()
    if ($app.MainWindowTitle -cne $ExpectedTitle) { throw 'CLOSE_TITLE_MISMATCH' }
    if (-not $app.CloseMainWindow()) { throw 'CLOSE_REQUEST_NOT_ACCEPTED' }
    if (-not $app.WaitForExit($TimeoutSeconds * 1000)) {
        throw 'CLOSE_NOT_OBSERVED_PRESERVE_STATE'
    }
    [pscustomobject]@{ action='Close'; state='PASS'; processId=$ProcessId; method='CloseMainWindow' } |
        ConvertTo-Json -Compress
    return
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
if (-not ('ImageVcNativePickerControlsV1' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class ImageVcNativePickerControlsV1 {
    public sealed class Item {
        public long Hwnd { get; set; }
        public long Parent { get; set; }
        public int Id { get; set; }
        public string Class { get; set; }
        public string Caption { get; set; }
        public bool Visible { get; set; }
        public bool Enabled { get; set; }
        public uint Pid { get; set; }
    }
    delegate bool EnumProc(IntPtr hwnd, IntPtr lparam);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, EnumProc proc, IntPtr lparam);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder b, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder b, int size);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr SendSet(IntPtr hwnd, uint msg, IntPtr w, [MarshalAs(UnmanagedType.LPWStr)] string text, uint flags, uint ms, out IntPtr result);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr SendRead(IntPtr hwnd, uint msg, IntPtr w, StringBuilder text, uint flags, uint ms, out IntPtr result);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", SetLastError=true)]
    static extern IntPtr SendCommand(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
    public static List<Item> Enumerate(long dialog, uint expectedPid) {
        var rows = new List<Item>();
        uint pid;
        if (GetWindowThreadProcessId(new IntPtr(dialog), out pid) == 0 || pid != expectedPid)
            throw new Exception("Dialog PID mismatch.");
        EnumProc callback = (h, unused) => {
            if (rows.Count >= 350) return false;
            var cls = new StringBuilder(128); var caption = new StringBuilder(160);
            GetClassName(h, cls, cls.Capacity); GetWindowText(h, caption, caption.Capacity);
            GetWindowThreadProcessId(h, out pid);
            rows.Add(new Item {
                Hwnd=h.ToInt64(), Parent=GetParent(h).ToInt64(), Id=GetDlgCtrlID(h),
                Class=cls.ToString(), Caption=caption.ToString(),
                Visible=IsWindowVisible(h), Enabled=IsWindowEnabled(h), Pid=pid
            });
            return true;
        };
        EnumChildWindows(new IntPtr(dialog), callback, IntPtr.Zero);
        if (rows.Count >= 350) throw new Exception("Native control limit exceeded.");
        return rows;
    }
    public static void SetAndReadback(long hwnd, string path) {
        IntPtr result;
        if (SendSet(new IntPtr(hwnd), 0x000C, IntPtr.Zero, path, 3, 5000, out result)==IntPtr.Zero)
            throw new Exception("Filename set timed out, nothing submitted.");
        var back=new StringBuilder(32768);
        if (SendRead(new IntPtr(hwnd), 0x000D, new IntPtr(back.Capacity), back, 3, 5000, out result)==IntPtr.Zero
            || !String.Equals(back.ToString(), path, StringComparison.OrdinalIgnoreCase))
            throw new Exception("Filename readback mismatch, nothing submitted.");
    }
    public static void Submit(long dialog, long button) {
        IntPtr result;
        if (SendCommand(new IntPtr(dialog), 0x0111, new IntPtr(1), new IntPtr(button), 3, 5000, out result)==IntPtr.Zero)
            throw new Exception("Dialog command outcome uncertain; do not retry.");
    }
}
'@
}

$root = [System.Windows.Automation.AutomationElement]::RootElement
$condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Window
)
$expectedDialog = if ($Action -eq 'Open') { '^Open$' } else { '^Save(?: As)?$' }
$clock = [Diagnostics.Stopwatch]::StartNew()
$dialog = $null
while ($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
    $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)
    $found = @($windows | Where-Object {
        $_.Current.ProcessId -eq $ProcessId -and
        $_.Current.Name -match $expectedDialog -and
        -not $_.Current.IsOffscreen
    })
    if ($found.Count -gt 1) { throw 'MULTIPLE_MATCHING_NATIVE_DIALOGS' }
    if ($found.Count -eq 1) { $dialog = $found[0]; break }
    $app.Refresh()
    if ($app.HasExited) { throw 'APPLICATION_EXITED_BEFORE_DIALOG' }
    Start-Sleep -Milliseconds 200
}
if ($null -eq $dialog) { throw "NATIVE_DIALOG_NOT_OBSERVED:$Action" }

$handle = [long]$dialog.Current.NativeWindowHandle
if ($handle -eq 0) { throw 'NATIVE_DIALOG_HANDLE_UNAVAILABLE' }
$rows = @([ImageVcNativePickerControlsV1]::Enumerate($handle,[uint32]$ProcessId))
$buttons = @($rows | Where-Object {
    $_.Pid -eq $ProcessId -and $_.Id -eq 1 -and $_.Class -eq 'Button' -and
    $_.Visible -and $_.Enabled -and
    (($_.Caption -replace '&','').Trim() -ieq $Action)
})
if ($buttons.Count -ne 1) { throw "NATIVE_CONFIRM_BUTTON_AMBIGUOUS:$($buttons.Count)" }

# Discover the actual filename input; do not assume Save and Open share a HWND hierarchy.
$nodes = $dialog.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
)
if ($nodes.Count -gt 1200) { throw 'UIA_CONTROL_LIMIT_EXCEEDED' }
$candidates = @()
foreach ($node in $nodes) {
    try {
        $info = $node.Current
        if ($info.ProcessId -ne $ProcessId -or $info.IsOffscreen -or -not $info.IsEnabled) { continue }
        if ($info.ControlType -notin @(
            [System.Windows.Automation.ControlType]::Edit,
            [System.Windows.Automation.ControlType]::ComboBox
        )) { continue }
        $value = $null
        if (-not $node.TryGetCurrentPattern(
            [System.Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { continue }
        if (([System.Windows.Automation.ValuePattern]$value).Current.IsReadOnly) { continue }
        $score = if ($info.AutomationId -match '(^|[^0-9])1148([^0-9]|$)|FileName') { 3 }
            elseif ($info.Name -match '(?i)file name') { 2 } else { 1 }
        $candidates += [pscustomobject]@{ Element=$node; Pattern=$value; Score=$score; Id=$info.AutomationId }
    } catch [System.Windows.Automation.ElementNotAvailableException] { }
}
$method = $null
if ($candidates.Count -gt 0) {
    $score = ($candidates | Measure-Object Score -Maximum).Maximum
    $best = @($candidates | Where-Object Score -eq $score)
    if ($best.Count -eq 1) {
        $selected = $best[0]
        ([System.Windows.Automation.ValuePattern]$selected.Pattern).SetValue($FilePath)
        $readback = ([System.Windows.Automation.ValuePattern]$selected.Pattern).Current.Value
        if ($readback -ine $FilePath) { throw 'UIA_FILENAME_READBACK_MISMATCH' }
        $method = 'UIA_ValuePattern'
    }
}

if ($null -eq $method) {
    $edits = @($rows | Where-Object {
        $_.Pid -eq $ProcessId -and $_.Class -eq 'Edit' -and $_.Visible -and $_.Enabled
    })
    # Some Windows common dialogs expose the filename edit with ID 1148; others
    # expose it under a parent ComboBox/ComboBoxEx32 with that ID.
    $likely = @($edits | Where-Object {
        $row = $_
        if ($row.Id -eq 1148) { return $true }
        $parent = $row.Parent
        for ($i=0; $i -lt 5 -and $parent -ne $handle -and $parent -ne 0; $i++) {
            $match = @($rows | Where-Object Hwnd -eq $parent)
            if ($match.Count -ne 1) { break }
            if ($match[0].Id -eq 1148) { return $true }
            $parent = $match[0].Parent
        }
        return $false
    })
    if ($likely.Count -eq 1) { $edits = $likely }
    if ($edits.Count -ne 1) {
        $classes = (($rows | Group-Object Class | ForEach-Object {
            "$($_.Name):$($_.Count)"
        }) -join ',')
        throw "FILENAME_FIELD_AMBIGUOUS:edits=$($edits.Count);uia=$($candidates.Count);classes=$classes"
    }
    [ImageVcNativePickerControlsV1]::SetAndReadback([long]$edits[0].Hwnd,$FilePath)
    $method = 'Win32_DynamicEdit'
}

if ($Action -eq 'Save' -and (Test-Path -LiteralPath $FilePath)) {
    throw 'SAVE_DESTINATION_APPEARED_BEFORE_CONFIRMATION'
}
[ImageVcNativePickerControlsV1]::Submit($handle,[long]$buttons[0].Hwnd)
[pscustomobject]@{
    action=$Action
    state='SUBMITTED_UNVERIFIED'
    method=$method
    processId=$ProcessId
    dialogHandle=$handle
    nativeChildren=$rows.Count
    uiaCandidates=$candidates.Count
} | ConvertTo-Json -Compress
