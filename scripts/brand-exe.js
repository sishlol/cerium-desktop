/* Sets the icon + version info on a built Cerium.exe without needing Wine/rcedit.
   Only used for cross-building on Linux/macOS. On Windows (and in the GitHub Action) electron-builder does this itself. */
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

const exePath = process.argv[2];
const icoPath = process.argv[3];
const version = process.argv[4] || '1.0.0';
if (!exePath || !icoPath) { console.error('usage: node brand-exe.js <exe> <ico> [version]'); process.exit(1); }

const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
const res = ResEdit.NtExecutableResource.from(exe);

// --- icon (replace every existing icon group with the Cerium .ico)
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const iconItems = ico.icons.map(i => i.data);
if (groups.length) {
  groups.forEach(g => ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, iconItems));
} else {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconItems);
}

// --- version info
const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const vi = vis[0] || ResEdit.Resource.VersionInfo.createEmpty();
const [maj, min, pat] = version.split('.').map(n => parseInt(n, 10) || 0);
vi.setFileVersion(maj, min, pat, 0, 1033);
vi.setProductVersion(maj, min, pat, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  FileDescription: 'Cerium', ProductName: 'Cerium', CompanyName: 'Eightey Inc.',
  LegalCopyright: 'Copyright © Eightey Inc.', InternalName: 'Cerium', OriginalFilename: 'Cerium.exe',
  FileVersion: version, ProductVersion: version
});
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('Branded', path.basename(exePath));
