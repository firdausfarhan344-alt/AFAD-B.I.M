// Builds Windows packages from Linux/macOS/Windows without Wine:
//  1. @electron/packager creates release/AFAD BIM-win32-x64/ (exe + runtime)
//  2. the logo is embedded into AFAD BIM.exe with resedit (pure JS)
//  3. electron-builder wraps it as a single portable .exe and a .zip
import { packager } from '@electron/packager';
import { build, Platform } from 'electron-builder';
import fs from 'node:fs';
import path from 'node:path';
import * as ResEdit from 'resedit';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const icoPath = path.join(root, 'build', 'icon.ico');

const [appDir] = await packager({
  dir: root,
  name: 'AFAD BIM',
  executableName: 'AFAD BIM',
  platform: 'win32',
  arch: 'x64',
  out: path.join(root, 'release'),
  overwrite: true,
  asar: true,
  icon: icoPath,
  appVersion: pkg.version,
  appCopyright: 'AFAD BIM',
  win32metadata: { CompanyName: 'AFAD', FileDescription: 'AFAD BIM', ProductName: 'AFAD BIM', InternalName: 'AFAD BIM' },
  ignore: [/^\/(src|tests|scripts|build|public|release|drawings-out|node_modules|\.git|\.claude)(\/|$)/, /^\/(index\.html|tsconfig\.json|vite\.config\.ts|README\.md|package-lock\.json|\.gitignore)$/],
  prune: true,
});

// Make sure the icon is embedded even where packager could not edit the exe.
const exePath = path.join(appDir, 'AFAD BIM.exe');
const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
const res = ResEdit.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups[0]?.id ?? 1;
const lang = groups[0]?.lang ?? 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('Packaged + icon embedded:', exePath);

await build({
  targets: Platform.WINDOWS.createTarget(['portable', 'zip'], 'x64'),
  prepackaged: appDir,
  config: {
    appId: 'com.afad.bim',
    productName: 'AFAD BIM',
    directories: { output: path.join(root, 'release'), buildResources: path.join(root, 'build') },
    win: { icon: icoPath, signAndEditExecutable: false },
    portable: { artifactName: 'AFAD-BIM-${version}-portable.exe' },
    zip: undefined,
    artifactName: 'AFAD-BIM-${version}-win-x64.${ext}',
  },
});
console.log('Done. See release/');
