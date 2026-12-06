// electron-builder 配置：NSIS 一键、按用户装到 %LOCALAPPDATA%\Programs\sidemate、x64。
// payload 不进 files：installer-assets.mjs 把它备成 .installer-cache/payload.7z 随包带上，
// installer.nsh 装时用随包 7za 直解到 resources/app/payload，不走默认的临时目录逐个复制。
// 签名：只有发版时给了证书指纹（SIDEMATE_SIGN_SHA1）才签，平时不签，见 sign.cjs。
// 交给 sign.cjs 签而不用 electron-builder 自己的：它会把微软签过的 dll 再签一遍、盖掉原来的签名
const { thumbprint, signForBuilder } = require('./sign.cjs')

const max = process.env.SIDEMATE_MAX === '1'
const signing = thumbprint() != null ? { signExts: ['.dll', '.node'], signtoolOptions: { sign: signForBuilder, signingHashAlgorithms: ['sha256'] } } : {}

module.exports = {
  appId: 'cn.deskware.sidemate',
  productName: '桌伴',
  asar: false,
  compression: max ? 'maximum' : 'normal',
  artifactName: `sidemate-setup-\${version}${max ? '-max' : ''}.\${ext}`,
  directories: { output: 'dist' },
  files: ['app/**/*', 'package.json', 'PRIVACY.md', 'LICENSE'],
  extraResources: [
    { from: '.installer-cache', to: '.' },
    // koffi 3 的 Windows 原生模块在单独的平台包里（koffi 的 optionalDependencies），electron-builder 收依赖时不带它：
    // 0.4.1 起装好的包里 koffi 一直加载不了，全屏收小岛、右键菜单还前台这些问 Windows 窗口的功能都悄悄关着（开发版正常）
    { from: 'node_modules/@koromix/koffi-win32-x64', to: 'app/node_modules/@koromix/koffi-win32-x64' },
  ],
  extraFiles: [{ from: 'THIRD-PARTY-NOTICES.txt', to: 'THIRD-PARTY-NOTICES.txt' }],
  win: { target: [{ target: 'nsis', arch: ['x64'] }], executableName: 'sidemate', icon: 'build/icon.ico', ...signing },
  nsis: {
    oneClick: true,
    perMachine: false,
    shortcutName: '桌伴',
    uninstallDisplayName: '桌伴',
    include: 'build/installer.nsh',
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
  },
}
