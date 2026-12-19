// Windows ignores Unix mode bits. Use the local system's Windows PowerShell and .NET ACL
// support, passing the path as data even when it contains spaces, quotes or wildcards.
// For a new file the bytes arrive over stdin and are written on the very handle
// that created the file. No secret appears in the command line or environment.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const ACL = `
$ErrorActionPreference = 'Stop'
$path = $env:MV_ACL_PATH
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:MV_ACL_ACTION -eq 'sandbox') {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'ReadAndExecute,Delete', 'Allow'))
  [IO.Directory]::SetAccessControl($path, $acl)
  if (![IO.Directory]::GetAccessControl($path).AreAccessRulesProtected) { exit 1 }
  exit 0
}
if ($env:MV_ACL_ACTION -eq 'create') {
  $acl = [Security.AccessControl.FileSecurity]::new()
  $acl.SetOwner($me)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'Allow'))
  try {
    $file = [IO.FileStream]::new($path, 'CreateNew', [Security.AccessControl.FileSystemRights]::FullControl, 'None', 4096, 'None', $acl)
  } catch {
    if ([IO.File]::Exists($path)) { exit 2 }
    throw
  }
  try {
    [Console]::OpenStandardInput().CopyTo($file)
    $file.Flush($true)
  } finally {
    $file.Dispose()
  }
}
$acl = [IO.File]::GetAccessControl($path)
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $me.Value) { exit 1 }
$allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
$rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if (!$rules.Count) { exit 1 }
foreach ($rule in $rules) {
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 1 }
}
`;

/** Creates a private file, checks an existing one or restricts an empty working directory. */
export function windowsAccess(path: string, action: 'check' | 'sandbox'): void;
export function windowsAccess(path: string, action: 'create', contents: string): void;
export function windowsAccess(path: string, action: 'create' | 'check' | 'sandbox', contents?: string): void {
  try {
    const system = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (!system) throw new Error();
    const shell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL], {
      env: { ...process.env, MV_ACL_PATH: resolve(path), MV_ACL_ACTION: action },
      windowsHide: true, timeout: 10_000, input: contents, stdio: ['pipe', 'ignore', 'ignore'],
    });
  } catch (error) {
    if (action === 'create' && (error as { status?: number }).status === 2) {
      throw Object.assign(new Error('file exists'), { code: 'EEXIST' });
    }
    throw new Error(`cannot ensure private access to ${path} (requires Windows PowerShell and owner-only NTFS permissions)`);
  }
}
