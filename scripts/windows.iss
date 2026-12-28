#ifndef AppVersion
  #error Pass /DAppVersion and /DArch to ISCC
#endif
[Setup]
AppId=org.clinsaber.workstation
AppName=ClinSaber
AppPublisher=PandaMed Team
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\ClinSaber
PrivilegesRequired=lowest
#if Arch == "arm64"
ArchitecturesAllowed=arm64
#else
ArchitecturesAllowed=x64compatible
#endif
OutputDir=..\release
OutputBaseFilename=ClinSaber-v{#AppVersion}-Windows-{#Arch}-Setup
UninstallDisplayIcon={app}\ClinSaber.exe
SetupIconFile=..\public\brand\clinsaber.ico
LicenseFile=..\LICENSE
Compression=lzma2/fast
SolidCompression=yes
ChangesAssociations=yes
CloseApplications=yes
RestartApplications=no
WizardStyle=modern

[Files]
Source: "..\release\ClinSaber-v{#AppVersion}\ClinSaber-win32-{#Arch}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\ClinSaber"; Filename: "{app}\ClinSaber.exe"
Name: "{userdesktop}\ClinSaber"; Filename: "{app}\ClinSaber.exe"

[Registry]
Root: HKCU; Subkey: "Software\Classes\.csmd"; ValueType: string; ValueData: "ClinSaber.Manuscript"; Flags: createvalueifdoesntexist uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\.csmd\OpenWithProgids"; ValueType: string; ValueName: "ClinSaber.Manuscript"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\ClinSaber.Manuscript"; ValueType: string; ValueData: "ClinSaber Manuscript"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClinSaber.Manuscript\DefaultIcon"; ValueType: string; ValueData: "{app}\ClinSaber.exe,0"
Root: HKCU; Subkey: "Software\Classes\ClinSaber.Manuscript\shell\open\command"; ValueType: string; ValueData: """{app}\ClinSaber.exe"" ""%1"""

[Run]
Filename: "{app}\ClinSaber.exe"; Description: "ClinSaber"; Flags: nowait postinstall skipifsilent
