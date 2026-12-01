using namespace System.Windows.Automation

param(
    [Parameter(Mandatory)] [ValidateRange(1, 2147483647)] [int] $QuickNotePid,
    [Parameter(Mandatory)] [ValidateSet('Select', 'Cancel', 'SelectAbsolute')] [string] $Action,
    [string] $FolderPath = '',
    [ValidateRange(1, 120)] [int] $TimeoutSeconds = 15
)

$ErrorActionPreference = 'Stop'
if ($Action -eq 'SelectAbsolute') {
    if ($FolderPath -notmatch '^[A-Za-z]:[\\/]' -or -not [IO.Directory]::Exists($FolderPath)) {
        throw 'SelectAbsolute requires an existing folder on a local drive.'
    }
    $FolderPath = [IO.Path]::GetFullPath($FolderPath)
} elseif ($Action -eq 'Cancel' -and $FolderPath) {
    throw 'Cancel does not take a folder path.'
} elseif ($FolderPath -match '(^|[\\/])(?:\.{1,2})($|[\\/])|^[\\/]|:|[\\/]$|[\\/]{2}') {
    throw 'Select requires a path relative to the folder initially shown by the picker.'
}

$targetProcess = Get-Process -Id $QuickNotePid
if ($targetProcess.ProcessName -ne 'quicknote') {
    throw "Process $QuickNotePid is not QuickNote."
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class QuickNotePickerWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string title);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr handle);

    [DllImport("user32.dll")]
    public static extern IntPtr GetDlgItem(IntPtr dialog, int id);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(IntPtr handle, uint message, IntPtr wParam,
        string text, uint flags, uint timeout, out UIntPtr result);
}
'@

function Test-PickerProcess([IntPtr] $Handle) {
    [uint32] $ownerPid = 0
    $threadId = [QuickNotePickerWindow]::GetWindowThreadProcessId($Handle, [ref] $ownerPid)
    return $threadId -ne 0 -and $ownerPid -eq $QuickNotePid -and -not $targetProcess.HasExited
}

function Find-Picker {
    $title = '选择工作区内的目录'
    $handle = [QuickNotePickerWindow]::FindWindow('#32770', $title)
    while ($handle -ne [IntPtr]::Zero) {
        if ((Test-PickerProcess $handle) -and [QuickNotePickerWindow]::IsWindowVisible($handle)) {
            return $handle
        }
        $handle = [QuickNotePickerWindow]::FindWindowEx([IntPtr]::Zero, $handle, '#32770', $title)
    }
    return [IntPtr]::Zero
}

function Wait-PickerCondition([scriptblock] $Check, [string] $Failure) {
    while ($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        $result = & $Check
        if ($result) {
            return $result
        }
        Start-Sleep -Milliseconds 100
    }
    throw $Failure
}

function Get-PickerElement {
    if (-not (Test-PickerProcess $dialogHandle) -or -not [QuickNotePickerWindow]::IsWindowVisible($dialogHandle)) {
        throw 'The QuickNote picker is no longer available.'
    }
    [AutomationElement]::FromHandle($dialogHandle)
}

function Invoke-PickerElement([AutomationElement] $Element) {
    $null = Get-PickerElement
    $Element.GetCurrentPattern([InvokePattern]::Pattern).Invoke()
}

function Invoke-PickerButton([int] $Id) {
    $button = Wait-PickerCondition {
        $null = Get-PickerElement
        $handle = [QuickNotePickerWindow]::GetDlgItem($dialogHandle, $Id)
        if ($handle -ne [IntPtr]::Zero -and (Test-PickerProcess $handle)) {
            return $handle
        }
    } "Could not find QuickNote picker button $Id."
    $null = Get-PickerElement
    # BM_CLICK targets this dialog's button without moving focus or using global keyboard input.
    if (-not (Test-PickerProcess $button) -or -not [QuickNotePickerWindow]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
        throw "Could not click QuickNote picker button $Id."
    }
}

function Set-PickerFolder([string] $Path) {
    $field = Wait-PickerCondition {
        $null = Get-PickerElement
        # The folder-name Edit is exposed as a Pane on some Windows UI Automation clients.
        $handle = [QuickNotePickerWindow]::GetDlgItem($dialogHandle, 1152)
        if ($handle -ne [IntPtr]::Zero -and (Test-PickerProcess $handle)) {
            return $handle
        }
    } 'Could not find the editable folder field in the QuickNote picker.'
    $null = Get-PickerElement
    [UIntPtr] $result = [UIntPtr]::Zero
    if (-not (Test-PickerProcess $field) -or [QuickNotePickerWindow]::SendMessageTimeout(
        $field, 0x000C, [IntPtr]::Zero, $Path, 0x0002, 2000, [ref] $result
    ) -eq [IntPtr]::Zero -or $result -eq [UIntPtr]::Zero) {
        throw 'Could not enter the target folder.'
    }
}

$clock = [Diagnostics.Stopwatch]::StartNew()
$dialogHandle = Wait-PickerCondition {
    $handle = Find-Picker
    if ($handle -ne [IntPtr]::Zero) {
        return $handle
    }
} "Could not find the folder picker for QuickNote process $QuickNotePid."

if ($Action -eq 'Cancel') {
    Invoke-PickerButton 2
} elseif ($Action -eq 'SelectAbsolute') {
    Set-PickerFolder $FolderPath
    Invoke-PickerButton 1
} else {
    if ($FolderPath) {
        $segments = $FolderPath -split '[\\/]'
        $itemType = [OrCondition]::new(
            [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, [ControlType]::ListItem),
            [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, [ControlType]::DataItem)
        )
        for ($index = 0; $index -lt $segments.Length; $index++) {
            $segment = $segments[$index]
            $condition = [AndCondition]::new(
                [PropertyCondition]::new([AutomationElement]::NameProperty, $segment),
                $itemType
            )
            $item = Wait-PickerCondition {
                (Get-PickerElement).FindFirst([TreeScope]::Descendants, $condition)
            } "Could not find folder '$segment' in the QuickNote picker."
            $null = Get-PickerElement
            $item.GetCurrentPattern([SelectionItemPattern]::Pattern).Select()
            if ($index -lt $segments.Length - 1) {
                Invoke-PickerElement $item
            }
        }
    }
    Invoke-PickerButton 1
}

$null = Wait-PickerCondition {
    -not (Test-PickerProcess $dialogHandle) -or -not [QuickNotePickerWindow]::IsWindowVisible($dialogHandle)
} "The QuickNote picker remained open after $Action."
Write-Output "QuickNote picker action completed: $Action"
