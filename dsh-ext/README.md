# @molcrafts/dsh-molvis

DSH 插件：在右侧栏的文件预览里用 [MolVis](https://github.com/MolCrafts/molvis) 打开分子结构和轨迹。

打开工作区里的 `.pdb`、`.xyz`、`.cif`、`.lammpstrj` 等文件时，预览的“打开方式”里多一项 **MolVis**：可旋转的 3D 结构，多帧文件带播放条。文件在磁盘上变化后自动重新读取，背景色跟随 DSH 主题。

Agent 通过工具 `molvis_open` 把一个结构文件展示给用户：调用完成时右栏自动打开该文件；之后在对话的工具行里点一下可以再次打开。

## 安装

```sh
npm pack                                   # 生成 molcrafts-dsh-molvis-<版本>.tgz，已包含查看器
dsh plugin --profile web add ./molcrafts-dsh-molvis-<版本>.tgz
```

然后按 DSH 原生方式重启该 Profile。直接从目录安装（`dsh plugin add <本目录>`）前先运行一次 `npm run vendor`。

## 只依赖 DSH

本包不 import 任何其他 Bundle，也不被任何 Bundle import。它用到的全部接口是 DSH 自己的：

| 位置                         | DSH 接口                                                | 用途                                                              |
| ---------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| `package.json`               | `dsh.bundle.patch`、`dsh.client`、`exports["./client"]` | 安装一行 Cordis 条目，声明浏览器半边                              |
| `src/index.mjs`（Host）      | `ctx.connection.fetch.register`                         | 在 `/api/molvis/viewer/...` 提供查看器文件，沿用 DSH 的浏览器认证 |
| `src/tool.mjs`（Host）       | `ctx.tools.register`                                    | 工具 `molvis_open`                                                |
| `client/client.js`（浏览器） | `ctx.documentPreviews.register`                         | 声明 MolVis 能打开哪些后缀                                        |
|                              | `ctx.slots.register`，slot `sidebar.right.tab.document` | 预览正文                                                          |
|                              | slot `tool.call.toolview`，key `molvis_open`            | 工具调用行；调用完成时用 DSH 给的 `openFile` 打开文件             |
|                              | `ctx.locale.register` / `bind`                          | 界面文字                                                          |
|                              | 模块表里的 `react`                                      | 不自带 React，不需要打包器                                        |

读文件、权限、重新载入、标签页都由 DSH 的文档预览负责；本包只拿到字节。

和 WiSE 一起安装时，两者互不知道对方。WiSE 自带的结构预览与本插件在部分后缀上重叠，两个都会出现在“打开方式”里，默认用哪个由 DSH 的排序决定（同档位下按后缀长度、再按注册先后）。

目标运行时：DSH `0.2.1-rc.2`（`package.json` 的 `engines.dsh`）。已验证：在官方 `0.2.1-rc.2`（未装 WiSE）上用 `dsh plugin --profile web add` 安装后浏览器实测文件预览；模型调用 `molvis_open` 后右栏自动打开是在 `0.2.1-rc.5` 上实测的，rc.2 的 `tool.call.toolview` 接口与之相同。未在 WiSE 部署里实测。

## 结构

```text
cordis.patch.yml          一行：- insert: [{ id: molvis, name: '@molcrafts/dsh-molvis' }]
src/index.mjs             Host 半边：把 viewer/ 下每个文件注册为一条精确 GET 路由
src/tool.mjs              工具 molvis_open
src/formats.mjs           后缀 → MolVis 格式
client/client.js          浏览器半边：注册渲染器（正文是一个 iframe）和工具行
viewer/host.js            iframe 内的页面：收字节，交给 <molvis-viewer>
viewer/dist/              MolVis 的自包含构建（npm run vendor 生成，不入 Git）
vendor.mjs                取 MolVis 构建
```

查看器放在同源 iframe 里：MolVis 的样式、键盘监听和 WebGL 上下文不进入 DSH 页面，关掉标签即整体释放。iframe 页面带 CSP，只能加载本源资源。父页面与 iframe 之间只有一条 `postMessage` 通道（`molvis-dsh/1`），双方都校验来源窗口和 origin。

`index.html` 不缓存，其余文件的 URL 带构建指纹并长期缓存；换一版查看器后 URL 随之改变。

## Agent 工具

| 工具          | 参数                                                   | 行为                                                                      |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| `molvis_open` | `file`：结构或轨迹文件路径，绝对路径或相对会话工作目录 | 检查后缀是 MolVis 能读的格式，返回路径；浏览器端的工具行请 DSH 打开该文件 |

工具不画图、不读文件，也不把结构数据返回给模型；文件是否存在由 DSH 的预览在打开时报告。只有调用在页面上从运行变为完成时才自动打开，重新进入历史会话不会自己弹出右栏。

工具注册在插件所在 Cordis 层的 `tools` 服务上；组合里没有 `tools` 或没有工具行 slot 时，对应部分不生效，其余照常。

## 支持的格式

| 格式          | 后缀                                     |
| ------------- | ---------------------------------------- |
| PDB           | `pdb` `ent`                              |
| XYZ           | `xyz` `extxyz` `exyz`                    |
| CIF           | `cif` `mmcif`                            |
| LAMMPS data   | `data` `lmp` `lammpsdata`                |
| LAMMPS dump   | `dump` `lammpstrj` `lmptrj` `lammpsdump` |
| SDF / MOL     | `sdf` `mol`                              |
| MOL2          | `mol2`                                   |
| GROMACS       | `gro` `trr` `xtc`                        |
| VASP          | `poscar` `contcar` `vasp` `chgcar`       |
| Gaussian cube | `cube` `cub`                             |
| DCD           | `dcd`                                    |

增减后缀改 `src/formats.mjs` 和 `client/client.js` 里的同一张表（测试会检查两处一致）。DSH 按后缀匹配，没有后缀的 `POSCAR`、`CONTCAR` 不会匹配。文件整份读入，大小上限是 DSH Host 的 `maxFileBytes`。

## 升级 MolVis

```sh
# 换一个 npm 发布版：改 package.json 的 molvis.viewer，然后
npm run vendor

# 用本仓库当前的 MolVis（先 npm run build:stage-viewer）
node vendor.mjs --from ../stage-viewer/dist
```

当前固定 `@molcrafts/molvis-stage-viewer@0.3.0`。

## 测试

```sh
npm test
```
