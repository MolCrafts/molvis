# MolVis 产品目标：架构能力差距与打磨路线

> 基于 2026-12-05 `dev` 分支（molvis）与 molpy 0.20.1（`crates/molrs`、`molwasm`）
> 的代码审查。证据以 `path:line` 给出，行号随代码演进会漂移，执行前请重新定位。

## 0. 区分"架构能力"与"内容"

对照 OVITO、Avogadro、PyMOL，真正的差距不在于少了几个算法或 modifier。
RDF、CNA、氢键、构建器、量化格式等都属于**内容**，应当通过扩展机制源源不断地
接入。本文关注的是**架构能力**：决定内容能否接入、能否组合、能否扩展到大体系、
能否保存与脚本化的那些结构。

| 层       | 问题                     | 标杆的做法                                                          |
| -------- | ------------------------ | ------------------------------------------------------------------- |
| 场景模型 | 场景里"有什么"、如何标识 | PyMOL 对象 + 命名选区；OVITO 每个 pipeline 一个场景节点             |
| 求值引擎 | 数据如何流经变换         | OVITO 惰性求值、逐 modifier 缓存、异步、DataCollection              |
| 命令面   | 一个动作能从哪里触发     | PyMOL：每个 GUI 动作都是 `cmd.*`，可撤销、可脚本化                  |
| 扩展机制 | 第三方能加什么           | OVITO：Python modifier/reader/overlay，pip 分发；Avogadro：脚本插件 |
| 渲染引擎 | 多大、多好看             | OVITO 10⁷ 原子交互 + Tachyon/OSPRay；PyMOL ray                      |
| 核心库   | 算法与数据语义放在哪     | 三者都有统一内核；MolVis 应以 molpy/molrs 为唯一内核                |

MolVis 的差异化依旧是：零安装、多宿主一致（Web / VS Code / Jupyter）、agent 与人
通过 RPC 共享同一可审阅场景、2D↔3D 联动编辑。架构目标是让这些差异化建立在一个
**能长到 OVITO/PyMOL 规模的地基**上。

## 1. 架构能力对照总表

| 能力                                          | PyMOL   | OVITO                     | Avogadro          | MolVis 现状                                                        | 级别                              |
| --------------------------------------------- | ------- | ------------------------- | ----------------- | ------------------------------------------------------------------ | --------------------------------- |
| 多个独立分子对象（各自表示/颜色/变换/可见性） | ✅      | ✅                        | ✅                | ❌ 一对 atom/bond mesh、一个全局样式                               | **P0**                            |
| 链/残基/分子层级                              | ✅      | 部分                      | ✅                | ❌ 扁平表 + 列                                                     | **P0**                            |
| 稳定原子身份（编辑/隐藏/删除后不变）          | ✅      | ✅（Particle Identifier） | ✅                | ❌ 行号即身份，commit/hide/delete 重编号                           | **P0**                            |
| 选择语言（层级、距离、命名选区、可报错）      | ✅      | ✅                        | 部分              | ❌ `new Function` JS 表达式，静默吞错                              | **P0**                            |
| 按选区叠加多种表示                            | ✅      | ✅（多个 vis element）    | 部分              | ❌ 全局唯一表示                                                    | **P0**                            |
| 管线缓存与增量求值                            | —       | ✅                        | —                 | ❌ 每次变化全量重跑，`getCacheKey` 是死代码                        | **P0**                            |
| 重计算不阻塞 UI、可取消                       | —       | ✅                        | —                 | ❌ modifier 全部主线程同步                                         | P1                                |
| 类型化数据容器（属性/全局属性/表/网格）       | —       | ✅                        | —                 | ❌ Frame + 无类型 side channel                                     | P1                                |
| 时间维度（任意帧的管线输出、时序、时间平均）  | 部分    | ✅                        | —                 | ❌ 跨帧 modifier 直读原始轨迹，绕过上游                            | P1                                |
| 声明式参数 schema（UI/保存/RPC/动画共用）     | 部分    | ✅                        | —                 | ❌ 手写 setter + 约 40 个手写面板；仅 10/43 可保存                 | **P0**                            |
| 完整会话持久化                                | ✅ .pse | ✅ .ovito                 | ✅ .cjson         | ⚠️ 漏选区/测量/标签/帧号/wrap/大部分 modifier 参数；按显示名还原   | **P0**                            |
| 统一可撤销命令（含管线、拖拽）                | ✅      | ✅                        | ✅                | ⚠️ 管线/数据源/拖拽不可撤销；commit 后旧历史指向错误原子；栈无上限 | **P0**                            |
| 每个 GUI 动作可脚本化                         | ✅      | ✅                        | 部分              | ⚠️ 53 个 RPC；两套命令系统；Python 手抄目录                        | **P0**                            |
| 面向 agent 的自描述（schema/内省）            | —       | —                         | —                 | ❌ `list_methods` 仅返回名字                                       | P1                                |
| 开放的格式/导出/表示/调色板注册               | ✅      | ✅                        | ✅                | ❌ 全部是闭合 union / switch                                       | P1                                |
| 插件版本约束、隔离、全宿主可用                | 部分    | ✅                        | 部分              | ❌ semver 不校验；VS Code 不加载插件                               | P1                                |
| 以 Python 扩展查看器（自定义 modifier）       | ✅      | ✅                        | ✅                | ❌ Python 只能远程控制                                             | P1                                |
| 10⁶–10⁷ 原子交互                              | 10⁵ 级  | ✅                        | 10⁴ 级            | ⚠️ ~10⁶ 上限；20-bit 拾取 ID 超限静默冲突；无 LOD/剔除             | **P0**（基准+正确性）/ P1（规模） |
| 离线高质量渲染                                | ✅ ray  | ✅                        | 部分              | ❌ 只有 WebGL 光栅截图；headless 强制 SwiftShader                  | P1                                |
| 统一内核                                      | ✅      | ✅                        | ✅（libavogadro） | ⚠️ 大量算法在 TS 重写，molrs 已有的未绑定                          | **P0**                            |

## 2. 分支柱诊断

### 2.1 场景模型：从"一张扁平表"到"对象 + 层级 + 稳定身份"

- **单场景**：`MeshRegistry` 只有一个 atom state 和一个 bond state
  （`stage/src/scene_index.ts:540-552`），`MetaRegistry` 只有一个 AtomSource/BondSource
  （`stage/src/entity_source.ts:411-414`），`System` 只有一条 Trajectory（`stage/src/system.ts:24-32`）。
- **多数据源被压平**：Augment 要求原子数相同（`stage/src/system/source_composition.ts:68-75`），
  Extend 把来源降格为 `source_id` 列（`:177-184`）。数据源的 `enabled` 只是参不参与合并
  （`stage/src/pipeline/pipeline.ts:549-563`）。
- **无层级**：`AtomMeta` 只有 `atomId/element/position`（`entity_source.ts:29-35`），
  residues block 只服务于 ribbon（`stage/src/artist/ribbon/backbone_block.ts`）。
- **身份即行号**：`entity_source.ts:217,236-247`；`commitScene` 压紧重编号（`stage/src/app.ts:584-597`）；
  Hide/Delete 重编号（`HideSelectionModifier.ts:10-11`）；拓扑变化清空选区
  （`stage/src/selection_reconciler.ts:43-61`）。
- **表示全局唯一**：`StyleManager._representation`（`stage/src/artist/style_manager.ts:107`）。
- **选择**：单一 live selection（`selection_manager.ts:43-49`）；表达式经 `new Function`
  编译（`stage/src/selection/expression.ts:105-113`），只能访问 `x/y/z/element/id/index`，
  逐原子异常被吞（`:40-42,83-85`），缺 element 列时返回空（`:67`）；对 RPC 传入的
  任意 JS 也是安全隐患。

**目标架构**：`Scene` 持有若干 `MolecularObject`；每个对象拥有自己的数据源、管线分支、
表示层、变换与可见性；原子身份是 `(objectId, stableAtomId)`，与行号解耦；层级
（model→chain→residue→atom、molecule）由 molrs 提供索引视图；选区是对稳定 ID 的
命名集合，由 molrs 选择引擎求值。

### 2.2 求值引擎：从"每次全量重跑"到"缓存、增量、异步、可时间寻址"

- 任意参数变化、帧切换都调用 `applyPipeline` → `pipeline.compute` 跑完所有 modifier
  （`app.ts:1445-1481,1646`；`pipeline.ts:590-630`）；RPC 改参一律 `fullRebuild`
  （`stage/src/transport/rpc/router.ts:1726`）。
- `getCacheKey()` 在约 15 个 modifier 中被覆写，但**没有任何调用方**（已核实）。
- modifier 之间传递一个 Frame + 无类型 `PipelineContext`（`stage/src/pipeline/types.ts:173-247`），
  其中混有 surfaces、polyhedra、`app` 句柄；modifier 直接调用 app（样式、overlay、原始轨迹），
  不是纯函数。读写哪些列无从得知。
- 重计算（`MolecularSurfaceModifier.apply`、`ClusterModifier`）在主线程同步执行；
  只有分析面板用 worker。
- 跨帧 modifier（`SmoothTrajectoryModifier.ts:41-60`、`TrajectoryLinesModifier.ts:71`）
  直读原始轨迹，绕过上游管线；分析子系统同样读原始轨迹
  （`page/src/ui/layout/analysis/GenericAnalysisPanel.tsx:387`），结果不回流管线。
- 参数无 schema，手写面板约 40 个（`page/src/ui/modes/view/modifiers/`）；`toProjectParams`
  只有 10/43 实现，RPC `set_params` 拒绝其余（`router.ts:1723-1725`）。

**目标架构**：modifier = `{ 参数 schema, 声明的输入/输出, 纯 compute(input, params, frame) → output, 可选 present(scene) }`。
引擎按 `(上游 revision, 参数 hash, 帧号)` 缓存每级输出，按声明的依赖做增量失效；
compute 可调度到 worker 并支持 `AbortSignal`；数据容器类型化（逐原子属性、全局标量、
表格、网格、体数据）；提供 `pipeline.evaluate(frame=k)`，使跨帧 modifier、时序、
分析都消费**处理后的**数据。参数 schema 复用分析注册表已有的 `ComputeSpec + ui_rows`
组合（`stage/src/analysis/registry.ts`），同时驱动 UI 自动生成、保存、RPC 校验与关键帧。

### 2.3 命令面：一个注册表，四个入口

- 两套并行系统：`@command` 注册表（13 个）与 RPC 目录（53 个，
  `stage/src/transport/rpc/catalog.ts:9-64`）。`rpcExposed` 标志从未被读取（`stage/src/commands/base.ts:60`）。
- RPC 缺：文件加载、格式导出、分析、测量、编辑/构建工具、插件命令、撤销/重做。
- Python 目录手写（`python/src/molvis/commands/catalog.py:35-108`），一致性测试靠扫描 TS 文本
  且只校验单向（`python/tests/test_wire_parity.py`），`camera.*` 已以裸字符串调用（`control.py:213,272`）。
- 无 schema 内省；事件只有 5 种固定通知（`stage/src/transport/event_forwarder.ts:42-90`）。
- 撤销：管线增删/重排、数据源、Manipulate 拖拽不进历史（`stage/src/mode/manipulate.ts:373-417`）；
  RPC 命令不进历史（`commands/base.ts:42-50`）；`commitScene` 重编号后不清历史；栈无上限
  （`core/src/command.ts:84-188`）。

**目标架构**：一个 `CommandRegistry`，每条命令带 id、参数/结果 JSON Schema、是否可撤销、
所需模式。RPC router、命令面板、快捷键、Python 绑定（生成而非手抄）、agent 内省
（`rpc.describe`）全部由它派生。所有改变场景的命令进入同一有界、可合并的撤销栈；
事件流覆盖管线、数据源、相机、对象变化，并支持订阅过滤。

### 2.4 扩展机制：开放词汇 + 可信的插件运行时

- 可扩展：modifier、mode、overlay 实例、部分 UI 面板、插件自定义 RPC。
- 闭合：文件格式（`stage/src/io/formats.ts:12-26`、`reader.ts:168,207`）、导出
  （`io/writer.ts:32`）、表示（`artist/representation.ts:6`）、调色板（`style_manager.ts:33-37`）、
  overlay 类型（`commands/overlays.ts:37`）。
- 运行时：正则改写 import 后 `import(blobUrl)`（`page/src/plugins/loader.ts:74-99,283`），
  在宿主 realm 拿到完整 `app`；manifest 的 `molvis` semver 范围"仅建议"不校验
  （`page/src/plugins/contract.ts:42`）；VS Code 声明 `molvis.plugins` 但不加载（`vsc-ext/package.json:605`）。
- Python 无法定义 modifier/reader/overlay；但已有高效的二进制 Frame 传输
  （`python/src/molvis/wire.py:257`、`transport/_codec.py`），是远程 modifier 的现成通道。
- `docs/development/extending.md:196-215` 描述的 overlay API 已与代码不符。

**目标架构**：每个闭合 union 改为字符串键注册表 + 描述符 + 工厂（`api.formats`、
`api.writers`、`api.representations`、`api.palettes`、`api.overlayTypes`）；插件声明能力并
经 semver 校验，三宿主一致加载；"远程 modifier"让 Python 以 molpy Frame 参与管线求值；
pip entry point 发现 Python 侧扩展。

### 2.5 渲染引擎：规模、正确性与质量

- 现状良好的部分：impostor + thin instance，两次 draw call（`stage/src/artist.ts:1304-1335`）；
  帧切换区分 position/full（`stage/src/system/frame_diff.ts:173-290`）。
- 内存：每原子 32 float（`atom_buffer.ts:92-97`），其中 16 float 矩阵 shader 不读；
  `ImpostorState` 按 2× 容量分配。10⁷ 原子仅实例数据约 2.5 GB，不可行。
- 每帧拷贝链：worker 从 WASM 拷出 → 主线程写回 WASM → f64→f32 交错 → JS 重算键中心/方向；
  `thinInstanceSetBuffer` 每次新建 GL buffer（未用 `bufferSubData`）。开启 Create bonds 时
  每帧都退化为 full rebuild（`frame_diff.ts:379`）。
- **正确性缺陷**（M0 已修复）：拾取 ID 曾为 12-bit mesh + 20-bit 实例，超过约 104 万
  原子后静默冲突；position 快路径曾忽略 `instanceMap`，去哨兵后播放写错槽位。
- 无 LOD、无分块、atom/bond mesh 关闭视锥剔除；高亮变化重传整份颜色/样式 buffer
  （`stage/src/highlighter.ts:212-224`）。
- 质量：仅 FXAA、半分辨率 SSAO2、DoF（`stage/src/world.ts:473-535`）；SSAO 很可能看到的是
  impostor 平面而非球面（未核实）；截图单 render target，受 `MAX_TEXTURE_SIZE` 限制；
  glTF 导出逐原子三角化；headless 强制 SwiftShader（`python/src/molvis/headless.py:58-62`）。
- 无任何性能基准或大 N 测试。

**目标架构**：SoA 紧凑实例数据在 worker 内直接生成为可转移 f32 buffer；持久动态 GPU
buffer + 子区更新（WebGPU 下 `writeBuffer`）；32-bit 整数拾取目标；空间分块 + 剔除 +
远距 LOD；渐进累积渲染路径（AO、软阴影、超采样）+ 分块高分辨率截图；headless 可用 GPU；
基准进 CI。

### 2.6 内核：把算法与语义沉入 molpy/molrs

molvis 通过 `core/package.json` 依赖 `@molcrafts/molwasm`（`file:../../molpy/molwasm/pkg`，
0.20.1），`core/src/molrs.ts` 是唯一网关。molrs 已有大量能力但 WASM 只暴露了一部分，
同时 molvis 在 TS 里重写了不少本应共享的算法。

**已在 Rust、未绑定（最便宜的收益）**

| molrs                                | 替换的 TS                                                     |
| ------------------------------------ | ------------------------------------------------------------- |
| `op/superpose.rs`（加权 Kabsch）     | `stage/src/system/superposition.ts`、`svd3.ts`                |
| `depict::Depictor`（2D 布局）        | `sketch/src/geometry/molecule_layout.ts`、`layout_refiner.ts` |
| `core/symmetry`（SymOp、SpaceGroup） | 无（解锁晶体对称/组装体）                                     |

**需要在 molrs 新增的核心概念**（按依赖顺序）

1. **选择引擎** `core/select`：语法（元素、名称、resname、chain、resid、molecule、
   `within`、`bonded`、`byres`、区域、命名选区引用、任意数值列比较）→ 掩码；带位置的
   解析错误；WASM / Python / C 共用。替换 `stage/src/selection/expression.ts` 与
   `molpy/python/molpy/core/selector.py`。
2. **层级视图** `core/hierarchy`：由 `chain`/`res_id`/`mol_id` 列构建 model→chain→residue→atom
   与 molecule 范围索引。替换 ribbon/大纲/拾取中的临时分组。
3. **稳定身份与变更集** `core/identity` + changeset：与行号解耦的原子 ID、帧间对齐、
   可逆编辑操作（加/删/改原子与键、改列）及其逆。替换 `stage/src/system/frame_diff.ts`、
   `source_composition.ts` 的 `AtomIdAlignment`、`edit_pool_positions.ts` 的部分逻辑，以及
   编辑池的稀疏 ID 成键图 `stage/src/system/topology.ts`。
4. **几何成键感知** `perceive/bonds`：共价半径/距离/成对窗口，PBC 感知，基于 `core/neighbors`。
   替换 `stage/src/algo/perceive_bonds.ts`、`bond_pairs.ts`。
5. **二级结构** `perceive/secondary`（DSSP）+ 主链轨迹提取。替换 `stage/src/artist/ribbon/dssp.ts`。
6. **表面网格** `compute/surface`：marching cubes、SAS/SES、alpha shape、凸包，输出 `TriMesh`。
   替换 `stage/src/algo/marching_cubes.ts`、`stage/src/algo/surface/*`（约 85 KB）。
7. **全镜像周期配对查询 + 组装体展开**：跨晶胞成键、配位多面体、BIOMT / 空间群展开。
   替换 `stage/src/algo/periodic_images.ts`、`coord_polyhedra.ts`、`boundary_ligands.ts`。

视觉状态（表示、颜色、相机）留在 MolVis；只有选区与 mrec 内嵌注释属于内核。

## 3. 路线图

依赖顺序：M0 → M1 → (M2, M3 可并行) → M4 → (M5, M6 可并行) → M7。
每个里程碑是一组可独立合并的 PR；跨仓库时先改 molpy，再改 molvis。

### M0 地基缺陷清理（已知 bug 与死代码）

- [x] 拾取 ID 超过 20-bit 时不再静默冲突（扩位或至少显式报错），附回归测试。
      ——2-bit 目标 + 30-bit 实例，越界抛 RangeError（`stage/tests/picker.test.ts`）。
- [x] 核实并修复 position 快路径忽略 `instanceMap` 的错槽问题，附回归测试。
      ——已确认为真缺陷；按 `getIdByIndex` 映射槽位到行（`stage/tests/artist/atom_buffer.test.ts`）。
- [x] `commitScene` 重编号后撤销历史不再指向错误原子（重映射或清空），附回归测试。
      ——commit 与 discard 一致地结束历史；跨 commit 的重映射留给 M2 稳定身份（`stage/tests/scene_session.test.ts`）。
- [x] 选择表达式求值错误对用户可见（RPC 返回错误、UI 显示），不再静默返回空。
      ——`ExpressionError`；管线 `modifier-invalid` → 状态栏警告（`stage/tests/selection/expression.test.ts` 等）。
- [x] 删除未使用的 `getCacheKey` 体系，或在 M3 中真正接入（二选一，不留死代码）。
      ——已删除；M3 以参数 schema 生成缓存键。
- [x] `build:molwasm` 去掉 `--out-name molrs` 遗留，`molwasm/pkg` 只含一份 wasm。
- [x] `docs/development/extending.md` 的 overlay 章节与代码一致。

### M1 内核下沉（molpy/molrs）

- [x] WASM 绑定 `superpose`、`Depictor`、`SymOp/SpaceGroup`；删除对应 TS 实现。
      ——molpy `bff6999a`（绑定）+ `eacb66a2`（Depictor 根原子两键弯折修复）；sketch 的
      布局改由 `Depictor` 完成，`superposition.ts`/`svd3.ts`/`layout_refiner.ts` 已删除。
      molrs `Depictor::complete`（全部原子已有有限 x/y 则原样保留，否则整体布局）+ WASM
      `Depictor.complete`：`MoleculeLayout`（`molecule_layout.ts`）删除，sketch 改为
      `MoleculeGraph.completeTopology` / `SketchBoard.loadTopology`，Python `sketch.load`
      不再注入 placer（`sketch/tests/molecule_graph_topology.test.ts`）。
- [x] molrs 选择引擎 + WASM/Python 绑定；molvis live 与 pipeline 两条选择路径都改用它；
      删除 `new Function` 求值；Python `selector.py` 改用它。
      ——molpy `ac663b66`（引擎+绑定）+ `b3378502`（无周期 `within` 剪枝，2 s→24 ms）：`molrs::core::{Selection, Formula, SelectError}`，WASM `Selection`/`Formula`，
      Python `mp.core.Selection`（取代 `ColumnSelector`）；跨绑定一致性由同一份
      `crates/molrs/src/core/select/cases.json` 在 Rust、wasm-bindgen、pytest 三处校验。
      列名即 molrs 规范键（`res_name` 而非 `resn`），不设关键字别名。molvis：
      `selectByExpression`（live，含编辑池）、Select/Expression Select（pipeline，`$名称`
      引用前序命名选区）、Compute property（`Formula`，失败即校验错误不再写 0）；
      `core/tests/selection_perf.test.ts` 验证 10⁶ 原子 < 200 ms。旧 JS 语法的已保存表达式不再兼容。
      WASM `SelectError` 带 `expression` 与 `Expression "<文本>": … (at a..b)` 消息：
      `selection/expression.ts` 删除，调用方直接用 `Selection`/`Formula`
      （`SelectionMask.byExpression`，`stage/tests/selection/expression_selection.test.ts`）。
- [x] molrs 层级视图 + WASM 绑定。
      ——molpy `5eba522e`：`molrs::core::Hierarchy`（残基 = `(chain, res_id, icode)`，链、分子
      `mol_id`，按首次出现排序，空 ID 不入组），WASM `Hierarchy`；`byres`/`bymol` 改经它分组。
      molvis：结构大纲（`structure_outline.ts`）、ribbon 残基轨迹（`draw_ribbon.ts`）、
      ribbon「Select residue」（`mode/residue_pick.ts`）改用它——插入码残基不再并入邻居，
      断链后（`A__brk1`）的残基也能选中。`topology.ts` 是编辑池的稀疏 ID 成键图而非层级，
      移入下一项（molrs `Topology` 为稠密索引、删原子重编号，不能直接顶替）。
- [x] molrs 稳定身份与变更集 + WASM 绑定。
      ——molpy `5f0748a2` + `e4f3d581`：`molrs::core::{IdGraph, Alignment, Changeset, Edit,
      FrameChange}`，WASM `IdGraph`/`Alignment`/`Changeset`/`frameChange`/`cellChange`。
      `Changeset::apply` 返回编辑后的帧与精确还原它的逆变更集（删原子带走其键并重编号其余键；
      无 `id` 列的块用按行位置的 `RemoveRows`）。molvis：`SceneIndex.topology` 即 molrs
      `IdGraph`（编辑池位置写入的 `incident`/`endpoints` 经它；重注册同一键 ID 不再残留在旧原子上，
      `stage/tests/scene_index.test.ts`），`topology.ts` 删除。
      帧变化：molrs `unplaced_atoms`（WASM `unplacedAtoms`，绘制也用它；`occupancy.ts` 删除）、
      `FrameChange::with_occupancy`（molpack 未放置原子）
      与 `between_revisions`（存储段更新 ID），WASM `frameChange(prev, next, occupancy)` /
      `frameChangeByRevision`：`frame_diff.ts` 删除，`system/trajectory.ts` 的
      `frameUpdateKind` 直接调用（`stage/tests/system/frame_update_kind.test.ts`）。
      源组合：molrs `Block::overlay`、`with_trajectory`（按 id 对齐，逐帧列 `PER_FRAME_KEYS`
      含镜像标志 ix/iy/iz）与 WASM `Frame.concat`/`frame.clone()`：`source_composition.ts`
      删除，广播/时间轴/贡献块/报错策略并入 `pipeline/data_source.ts` 的 `composeSources` /
      `extendFrames`（`stage/tests/pipeline/source_composition.test.ts`）。
- [x] molrs 成键感知、DSSP、表面网格、全镜像配对；删除对应 TS 实现。
      ——成键感知（`perceive::BondPerception`：距离 / 共价半径 / 元素对窗口）、全镜像配对
      （`core::image_pairs`）与 VESTA 边界模式 2（`perceive::boundary_partners`）：
      `PerceiveBonds`、配位多面体、`withBoundaryLigands` 改走 molrs，`BondPairTable`、
      `periodicImagePairs`、`needsExplicitImages`、`latticeShifts`、`forEachPointPair` 已删除；
      镜像成键从仅 pairs 推广到全部判据，边界配体不再限于一个晶胞内。
      帧级成键 `BondPerception::bond_frame`（`FrameBonding`：占位哨兵、未知元素、是否用晶胞；
      xu/yu/zu 自动自由边界；无 `atomic_number` 时读 `element` 符号；镜像列 `IMAGE_KEYS`）、
      `with_boundary_partners`（配体副本作为原子行追加）与配位多面体
      `perceive::coordination_polyhedra`（凸包 / 共面扇形、特征边、薄晶胞全镜像、
      `centre_rows`）进 molrs 并绑定 WASM（`bondFrame`、`bondImageKeys`、
      `withBoundaryPartners`、`coordinationPolyhedra[InCell]`）。`perceive_bonds.ts`、
      `bond_pairs.ts`、`periodic_images.ts`、`coord_polyhedra.ts`、`boundary_ligands.ts`
      全部删除：配对规格校验并入 `ComputeBondsModifier`，边界簇标记并入 `BoundaryModifier`，
      面/边网格并入 `CoordinationPolyhedraModifier`，力场预检 `perceiveForceFieldBonds`
      在 `optimize/job_runner.ts`，键镜像位移直接读 `box.h()`
      （`stage/tests/modifiers/ComputeBondsModifier.boundary.test.ts`）。
      DSSP 与 Zhang–Skolnick（`perceive::dssp` / `zhang_skolnick`）：`ribbon/dssp.ts` 删除，
      在 1bcu（249 残基）上与原 TS 逐残基一致。
      表面网格（molpy `bfa45f4f` + `67b37a1c` + `9d4a9199`，`molrs::surface`）：marching cubes
      （三斜、周期）与晶胞封盖、vdW/SAS/SES 场（Tkatchenko/Bondi 半径、精确欧氏距离变换）、
      凸包与球面采样包络、Delaunay 与 alpha shape、孔道标记（周期维度）、梯度法向、
      顶点孔归属与多数类；WASM 全部绑定。`MolecularSurfaceModifier`、`IsosurfaceModifier`、
      配位多面体凸包改走 molrs；`marching_cubes.ts` 与 `algo/surface/*`（`grid_field.ts`
      读帧除外）删除。未知元素逐原子取 1.7 Å 并报告（原 TS 只在整列缺失时报告），零探针
      回落到 vdW 包络（`stage/tests/modifiers/MolecularSurfaceModifier.test.ts`）。
- 验收：上述 TS 文件全部删除；molvis 现有测试全绿；同一选择表达式在 Python 与浏览器
  返回相同掩码（跨绑定一致性测试）；`within 5 of (res_name LIG)` 在 10⁶ 原子上 < 200 ms。
  ——第 2 节与上述各项点名的 TS 文件全部删除，包括 `selection/expression.ts`、
  `system/frame_diff.ts`、`system/source_composition.ts`、`sketch/src/geometry/molecule_layout.ts`。

### M2 场景对象模型

- [x] `Scene` → `MolecularObject[]`；每个对象拥有数据源、管线分支、变换、可见性。
      ——`stage/src/scene/molecular_object.ts`：对象自带 System/ModifierPipeline/SceneIndex/Artist 与
      `root` 变换节点，所有图层（原子、键、盒、带状、表面、云、标签投影）挂在 `root` 下；
      `MolecularScene`（`molecular_scene.ts`）管理对象生命周期，`app.primary` 即原单场景。
      `PipelineContext.app` 删除，改为 `context.object`；`applyVisibility(object, …)`
      （`stage/tests/scene/molecular_object.test.ts`、`molecular_scene.test.ts`）。
- [x] SceneIndex、拾取、选区、高亮以 `(objectId, stableAtomId)` 为键。
      ——每个对象自带 SceneIndex/SelectionManager/Highlighter；`AtomRef { objectId, atomId }`
      与 `MolecularScene.select/selectedAtoms`。拾取改为 8-bit 图层（`uPickLayer`）+ 24-bit 实例，
      `PickLayers` 为每个可见对象的原子/键层编号，命中带 `object`；Select 模式作用于命中对象，
      其余模式只作用于主对象（`stage/tests/scene/object_selection.test.ts`、`tests/picker.test.ts`）。
      稳定原子 id 跨编辑保持留给本里程碑第 5 项。
- [x] 表示改为对象内的**表示层列表**：`{ selection, representation, style }`，同一原子可被多层绘制；
      默认单层保持现有行为。
      ——`object.layers`（`stage/src/scene/representation_layers.ts`）叠加在管线默认绘制之上；
      每层经 `LayerDrawing`（独立 SceneIndex + Artist，网格挂在对象 `root` 下）由
      molrs `Frame.subset`（molpy `8ae1fb98` WASM 绑定）取选中原子与其间键绘制。表示改为绘制参数：
      `ArtistOwner.representation()`、`StyleManager.getAtomStyle(element, representation)`。
      层仅用于显示，拾取/选区/编辑仍在默认绘制上（`stage/tests/scene/representation_layers.test.ts`）。
- [x] 命名选区作为对象/场景级一等实体（创建、重命名、引用、持久化）。
      ——`object.selections`（`stage/src/scene/named_selections.ts`）：表达式或原子 id 列表，
      按创建顺序求值，`$名称` 只能引用更早的选区（无环）；重命名改写所有 `$引用`（含表示层），
      被引用时删除报错；每次管线计算预置进 `selectionSet`，表示层选区可用 `$名称`；
      工程文件 `selections` 字段保存/恢复（`stage/tests/scene/named_selections.test.ts`、
      `tests/project/project_view_pipeline.test.ts`）。
- [x] Hide/Delete/commit 不再改变用户可见身份；选区跨编辑、跨帧保持。
      ——原子身份 = `id` 列，缺省为行号（`stage/src/pipeline/atom_identity.ts`）；Hide/Delete 在无 `id`
      时写入保留原子的原行号，commit 为每个原子写 `id`（沿用源 id，新增原子取最大值之后）；
      原子列表型命名选区、`object.nameSelection`、结构更新前后的选区（`captureSelection` /
      `restoreSelection`，取代“整帧变化即清空”）都按身份存取（`stage/tests/scene/atom_identity.test.ts`、
      `tests/build_frame_from_scene.test.ts`、`tests/selection_reconciler.test.ts`）。
      另修复表示层释放子集 Frame 后其 SceneIndex 仍读取的空指针。
- 验收：分别加载蛋白与配体为两个对象，蛋白 cartoon + 配体 ball-and-stick + 口袋表面同屏，
  各自着色与平移；删除若干原子后既有命名选区仍指向原原子。
  ——已验收（`stage/tests/scene/m2_acceptance.test.ts`）：两个对象，蛋白 cartoon（ribbon 网格挂在蛋白
  `root` 下）、配体经表示层 ball-and-stick 单独着色，口袋 = `scene.atomsNear(蛋白, 配体, 5)` 存为
  原子列表选区 + `byres $near`，表面由 `$pocket` 限定；平移蛋白不动配体；删除前两个残基后
  `pocket` 仍为残基 4–6。

### M3 管线引擎 v2

- [x] modifier 声明参数 schema 与输入/输出（读写的列、产出的数据类型）。
      ——`stage/src/pipeline/param_schema.ts`：参数种类 number/boolean/enum/string/expression/element/
      color/vector3/list/record（数字、字符串、元素、颜色可 `nullable`），`io = {reads, writes, produces}`。
      `BaseModifier` 以 `schema` 派生 `params()`/`setParams()`（严格，`ParamError` 列出全部问题）/
      `restoreParams()`（宽松，坏字段保留原值并报告），`checkParams` 做跨字段校验。全部内置
      modifier 已声明（`stage/tests/pipeline/modifier_schema.test.ts` 逐个断言 io 非空、键一致、
      往返与拒绝未知键）；工程保存/加载与 RPC `pipeline.set_params` 改走 schema，删除
      `ProjectParamsCarrier`（`tests/transport/rpc/set_params.test.ts`、
      `tests/project/project_view_pipeline.test.ts`）。
- [x] 类型化数据容器：逐原子属性、全局属性（逐帧标量）、表格、网格、体数据；移除
      `PipelineContext` 中的 ad hoc 通道与 `context.app` 直接访问。
      ——`PipelineOutputs`（`stage/src/pipeline/outputs.ts`）：`selections`、`attributes`（逐帧标量/向量，
      键 `<step id>.<name>`）、`tables`（列式）、`surfaces`、`polyhedra`；逐原子属性仍是 `atoms` 列，
      网格/体数据仍是 `grid` 块。删除 `selectionSet`/`selectionCache`（合并为 `outputs.selections`）与
      无人读取的 `selectedBondIds`/`suppressHighlight`；`context.app` 已无引用。Center of mass 与
      Radius of gyration 发布逐簇表格与簇数属性；步骤缓存按 `OUTPUT_CHANNELS` 回放全部输出
      （`stage/tests/pipeline/pipeline_outputs.test.ts`）。`postRenderEffects` 留待 compute/present 分离一项处理。
- [x] 逐级缓存 `(上游 revision, 参数 hash, 帧号)` + 依赖驱动的增量失效。
      ——`stage/src/pipeline/step_cache.ts`：每个非绘制步骤保留最近一次运行，键 = 帧号 + 输入 Frame
      revision（对象身份，变换不可变）+ 作用域掩码 revision + `params()`；选区生产者另含命名选区
      revision 与已发布掩码，声明 `style.categorical` 的着色步骤另含分类主题。命中时回放输出帧、
      `currentSelection` 与写入 context 的掩码/表面/多面体/后处理效果。依赖按数据而非列表位置：
      上游重算但输入帧与作用域未变的步骤照样复用。数据源合成头按源帧身份记忆化，同帧重算时整条管线
      命中（`stage/tests/pipeline/pipeline_cache.test.ts`：改末级参数只重跑末级、未变不重跑、换帧全重跑、
      未作用域步骤不随上游选区重跑、`$name` 依赖与分类主题切换触发重算）。
- [x] compute 与 present 分离；重 compute 在 worker 中运行，可取消，最新请求优先。
      ——`ModifierPipeline.compute` 只在本次仍是最新请求时呈现：新调用中止进行中的运行
      （`context.signal`），被取代的运行在下一步前以 `PipelineCancelledError` 结束、不再绘制，
      `app.applyPipeline` 返回 `null`；`pipeline.cancel()` 供页面管线面板的“停止计算”按钮调用。
      `pipeline.evaluate(k, object)` 只算不画（box provider 仍写入晶胞），使用独立步骤缓存，
      不扰动当前帧。Molecular surface 的构建抽为纯函数 `algo/surface/molecular_surface_build.ts`，
      在共享 compute worker 上作为 `surface` 作业运行，取消即放弃等待并撤销排队作业
      （`stage/tests/pipeline/pipeline_present.test.ts`：被取代运行不绘制、evaluate 不绘制且不破坏缓存、
      worker 表面可取消）。
- [x] `evaluate(frame=k)`：跨帧 modifier、时序面板、分析面板消费管线输出。
      ——`PipelineContext.upstreamAt(k)` 在第 k 帧求值当前步骤之前的管线（不呈现，独立步骤缓存与合成头记忆），
      Smooth trajectory、Displacement vectors、Freeze property、Generate trajectory lines 改读它而非原始轨迹
      （Freeze 不再依赖“先看到哪一帧”，固定取上游第 0 帧）。`PipelineTrajectory` 把管线求值包成分析帧源，
      通用分析（worker 与主线程两条路线）、RDF、MSD 均改读它；质心/回转半径直接显示步骤发布的表格。
      选区生产者发布 `<id>.count`；步骤属性面板新增 “Over frames” 区块，用 `evaluateSeries` 逐帧求值所选属性并
      绘制折线，可停止（`stage/tests/pipeline/pipeline_evaluate.test.ts`：位移/平滑/冻结读上游、选区计数、
      `PipelineTrajectory`、序列；`page/tests/ui/step_series.test.ts`）。
- [x] 由 schema 自动生成 modifier 属性面板；手写面板只保留确需定制的少数。
      ——`page/src/ui/modes/view/modifiers/SchemaParamsPanel.tsx` + `SchemaParamField.tsx` 按参数种类生成
      表单（数值用 `NumericSetting`，列表可增删，记录分组，可空字段清空即 null），提交走 `setParams`，
      `ParamError` 显示在面板内；`resolveModifierPanel` 对无手写面板的 modifier 回退到它
      （`page/tests/plugins/modifier_panels.test.ts`）。删除仅为表单的 Compute property、Edit types、
      Smooth/Unwrap trajectories、Freeze property 手写面板；其副作用（换模式重置 unwrap 状态）移入
      modifier。保留的手写面板都有表单表达不了的行为（滑块预览、实时读数、配套操作）。
- 验收：改末级 modifier 参数时上游不重算（测试断言调用次数）；表面计算期间 UI 保持 60 fps
  且可取消；所有内置 modifier 参数可保存、可 RPC 设置、可经 schema 校验。
  ——`pipeline_cache.test.ts` 断言改末级参数只重跑末级；表面在共享 compute worker 上构建，主线程只等待，
  `pipeline_present.test.ts` 断言可取消；`modifier_schema.test.ts` 对全部内置 modifier 断言 schema 往返与拒绝，
  `set_params.test.ts` 覆盖 RPC 设置与校验错误。

### M4 统一命令面

- [x] 合并 `@command` 与 RPC 目录为一个带 JSON Schema 的 `CommandRegistry`。
      ——`stage/src/commands/registry.ts`：`CommandSpec = {name, title, description, params, run}`，参数用与 modifier
      相同的 `param_schema` 声明（新增 `json` 种类与 `required`），执行前校验（填默认值、拒绝未知/缺失/类型错误，
      `ParamError` 逐条列出），`describe` 导出 JSON Schema。内置命令按组位于 `stage/src/commands/catalog/`
      （scene/selection/pipeline/view/camera/overlay + `rpc.list_methods`/`rpc.describe`）。删除 `@command` 装饰器、
      `transport/rpc/catalog.ts`、`registerRpcExtensionHandler` 与 `registerDefaultCommands`；RPC router 只做解析、
      会话门与错误码映射（`ParamError` → -32602）。原仅 `app.execute` 可达的 overlay 增删改、相机转台、
      属性设置现以 `overlay.add/update/remove`、`camera.animate`、`scene.set_attribute` 经 RPC 可达；插件命令与插件
      RPC 方法注册进同一注册表（`stage/tests/commands/command_registry.test.ts`）。
- [x] RPC router、命令面板、快捷键由注册表派生；`rpc.describe` 返回完整 schema。
      ——`CommandSpec` 增加 `shortcut`（`Mod+Shift+Z`）、`palette`、`available(app)`；新增 `history.undo/redo`，
      `scene.commit` 绑定 `Mod+S`。`stage/src/commands/shortcut.ts` 提供 `matchesShortcut`/`commandForKey`/
      `formatShortcut`/`paletteCommands`。页面 `useCommandShortcuts` 取代 ViewerToolbar 手写的 Ctrl+S/Z 处理；命令面板
      的保存/撤销/重做条目改由注册表生成（含快捷键与可用性）；快捷键对话框的 “Commands” 一节由注册表列出。
      router 自 M4 第 1 项起即只经注册表分派，`rpc.describe` 含每个命令的 JSON Schema 与快捷键
      （`stage/tests/commands/command_surfaces.test.ts`）。
- [x] Python 绑定由注册表生成（构建时产物），删除手写 catalog 与文本扫描式一致性测试。
      ——`npm run gen:python-commands` 将 `commands.describeAll()` 写入 `python/src/molvis/commands/registry.json`
      （随 wheel 打包）；`stage/tests/commands/python_bindings.test.ts` 在提交的副本过期时失败。Python 的
      `molvis.commands.registry` 由该文件生成 `COMMANDS` 与 `check_call`，`Molvis.send_cmd` 发送前拒绝未知方法、
      未知参数与缺失的必填参数（`CommandCallError`）。删除 `commands/catalog.py`（`FrontendCommands`）与
      `test_wire_parity.py` 中正则扫描 TS 源码的 `TestRpcCatalogParity`（`python/tests/test_command_registry.py`）。
- [x] 所有改变场景的命令（含管线增删/重排、数据源、拖拽结束、RPC 调用）进入同一有界、
      可合并的撤销栈；撤销/重做可经 RPC 调用。
      ——core `CommandManager` 有上限（默认 100 步，超出丢弃最旧并调用 `discard()`），步可 `mergeWith` 合并
      （仅合并紧接着执行的一步，撤销/重做后关闭），`isEmpty()` 的空步不入栈。管线列表的编辑经
      `app.editPipeline(edit)`（`PipelineEditCommand` 记录前后 `PipelineLayout`，撤销恢复原对象与连线）：增删、
      重排、启用、作用域、归属、数据源增删（移除的数据源被引用期间不释放，`followSources` 让 System 跟随）；
      参数修改为 `SetModifierParamsCommand`，同一步同字段的连续修改合并为一步。manipulate 拖拽结束记为
      `MoveAtomsCommand`。RPC 的 `pipeline.*`、`scene.add/remove_data_source`、`scene.draw_box`、
      `scene.set_attribute`、`view.set_style/representation/material`、`overlay.*` 均入栈；修正 overlay/mark/attribute
      命令只返回逆命令、不执行的 `undo()`；删除未用的 `MoveSelectionCommand`。页面管线面板、选择面板、参数面板、
      父级选择均入栈。Python 新增 `stage.undo()`/`stage.redo()`（`history.undo/redo`）
      （`core/tests/command.test.ts`、`stage/tests/pipeline/pipeline_history.test.ts`、
      `stage/tests/commands/move_atoms.test.ts`）。
- [x] 补齐 RPC：文件加载、格式导出、分析运行、测量、编辑/构建、插件命令。
      ——`scene.load_file`（文本或 buffer 0，replace/augment/extend，走 `loadFileContent`）与 `scene.export`
      （任一可写格式，文本或二进制回复；与页面/VS Code 导出一样带 `sourceFrame`，保留盒子与额外列——页面和
      VS Code 原先丢失它们，一并修正）；`analysis.list`/`analysis.run`（页面同一注册表、默认参数与可用性检查，
      在求值后的管线上运行，支持帧范围与选择表达式）；`measure.distance/angle/dihedral`（几何移入
      `stage/src/coords/measure.ts`，与 Measure 模式共用，最小镜像复用 `micDisplacements`；二面角符号改为 IUPAC
      约定，并修正 Measure 模式每次位移都泄漏一份 box 的问题）；`edit.delete_atoms/delete_bonds/set_element/
      set_bond_order`（每次调用一个撤销步）。插件命令以 `plugin.<id>.<name>` 经 RPC 可达，Python 对 `plugin.*`
      放行。未做：插件注册的分析只在页面注册表中，`analysis.*` 看不到（`stage/tests/commands/rpc_coverage.test.ts`、
      `io_commands`、`analysis_commands`、`measure_edit_commands` 测试）。
- [x] 事件流覆盖对象、管线、数据源、相机、撤销栈；支持订阅过滤。
      ——`EventForwarder` 新增 `pipeline_changed`（增删、移动、作用域、归属、清空、撤销恢复）、
      `data_source_added/removed`、`object_added/removed`（`MolecularScene` 现在发出对象事件）、
      `history_changed`（`can_undo/can_redo`）与 `camera_changed`（默认关闭，订阅后才发）。订阅过滤由
      `Session` 持有的 `SessionEventFilter` 决定，`events.list/subscribe/unsubscribe` 按名称或 `前缀*`
      修改，未知名称 -32602 且不改变状态；未连接会话时发默认事件。Python 增加 `scene.subscribe()/
      unsubscribe()` 与 `scene.can_undo/can_redo` 缓存；绑定已重新生成，文档列出全部事件
      （`stage/tests/transport/event_stream.test.ts`、Python `test_events`/`test_command_registry`）。
- 验收：一个由 UI 完成的完整工作流可被录制为命令序列并在 headless 中重放得到相同截图；
  Python 中不再出现裸字符串方法名。

### M5 开放词汇与插件运行时

- [x] 格式读写、表示、调色板、overlay 类型改为注册表，插件 API 暴露对应注册方法；
      内置项也经同一注册表注册。
      ——`registerFormatReader`/`registerFormatWriter`（`stage/src/io/format_readers.ts`、`format_writers.ts`，
      内置 molrs 格式在 `builtin_formats.ts` 经同一调用注册；`formats.ts` 仍无依赖供 VS Code 激活包使用）、
      `registerRepresentation`、`registerElementPalette`、`registerCategoricalTheme`、`registerOverlayType`，均返回
      注销函数、重复 id 抛错；`FileFormat`/表示/调色板 id 改为 `string`。打开与导出对话框、View 页选择器、
      `scene.load_file`/`scene.export`/`view.set_*`/`overlay.add`（改为 `{type, props}`，props 按类型 schema 校验）
      全部在运行时读注册表，撤销移除 overlay 也经注册表重建。插件 API 新增 `api.formats.registerReader/
      registerWriter`、`api.representations.register`、`api.palettes.registerElementPalette/
      registerCategoricalTheme`、`api.overlays.registerType`，id 统一加 `plugin.<id>.` 命名空间并在卸载时注销。
      Python 不再用固定列表预先拒绝主题/调色板/表示 id，由前端校验。限制：插件格式只走整读，不进流式 worker；
      项目文件尚不保存 overlay（M7，已补上）。
- [x] 插件 manifest 的 `molvis` semver 范围强制校验；替换正则 import 改写为可靠的
      import map 或打包约定。
      ——manifest 的 `molvis` 改为必填，`checkHostCompatibility` 用 `semver` 校验（缺失、非法、范围不含宿主版本
      均拒绝加载，错误同时给出要求与宿主版本）。正则改写全部删除，改为打包约定：`pluginExternals` 的每个宿主
      模块都是 `var globalThis.__MOLVIS_PLUGIN_HOST_MODULES__["<id>"]` 外部（前缀覆盖 `externalsType`），宿主
      `publishPluginHostModules` 先把带 `default`/`__esModule` 互操作的模块挂到该全局，插件为单文件 ES 模块
      （all-in-one），加载器把取回的文件原样作为 blob 导入；违反约定时导入错误会指明两条规则。已用真实 rspack
      构建一个玩具插件验证：产物无裸导入，默认与具名导入都解析到宿主模块（`page/tests/plugins/loader.test.ts`）。
      注意：以旧 SDK 构建的插件（含裸导入）需用新 `@molcrafts/molvis-plugin` 重新构建。
- [x] VS Code 宿主加载插件，与 Web、Jupyter 行为一致。
      ——`molvis.plugins` 不再是保留项：`getPageHtml` 读取该设置并经 `__MOLVIS_VSCODE_INIT__.mount.plugins` 注入，
      `bootstrapPage` 把它交给 `mountMolvisApp`，与 Web 的 `?plugins=`、Jupyter 的 `plugins=[…]` 走同一条
      `MountOpts.plugins → pluginManager.restore` 路径（与 Settings 安装项合并）；Page、Quick look 与自定义编辑器
      都加载。webview CSP 已允许 https 取回与 blob 导入。设置在面板打开或 Reload View 时读取；配置文档与设置说明
      已更新（`vsc-ext/tests/extension/mountInject.test.ts`）。
- [x] 远程 modifier：Python 回调经现有二进制 Frame 通道参与管线求值（带缓存与超时）。
      ——前端新增反向请求通道：`OutboundCalls`（`stage/src/transport/remote_calls.ts`，按 id 等待回复、超时、
      取消、断线时全部拒绝），`WebSocketBridge.call` 经 `Session.call` 暴露。`RemoteModifier` 把每帧以二进制
      Frame 线格式发为 `modifier.apply`，用返回的帧继续管线；按"帧号:输入修订"缓存最近 64 个回复，超时（参数
      `timeout_ms`）或无会话时报错并指名该步骤。`pipeline.add_remote_modifier` 经撤销历史添加。Python 侧
      `WebSocketTransport.handle` 在工作线程上逐个应答前端请求（异常变为 JSON-RPC 错误），
      `stage.add_python_modifier(fn)` / `@stage.python_modifier()` 注册 `fn(frame, frame_index) -> Frame`。
      验收用真实 socket 测试：Python 函数给每个原子加 `score` 列并随帧号变化（`stage/tests/modifiers/
      remote_modifier.test.ts`、`python/tests/test_python_modifier.py`；文档 `docs/interfaces/python/modifiers.md`）。
- [x] Python 侧扩展经 pip entry point 发现。
      ——新模块 `python/src/molvis/extensions.py`：入口组 `molvis.extensions`，每项指向 `setup(stage)`；
      每个新 stage 构造末尾按名字顺序调用（复用已缓存的 stage 不重复调用），`stage.extensions` 列出已运行的扩展。
      加载失败、不可调用或 setup 抛错都抛 `ExtensionError` 并指名该扩展，且半成品 stage 不留在注册表；
      `Molvis(extensions=False)` 可跳过，`extensions.discover()` 列出已安装项。扩展可在 setup 中注册 Python
      modifier（上一项）。测试 `python/tests/test_extensions.py`；文档见 `docs/interfaces/python/modifiers.md`。
- 验收：一个第三方插件同时新增一种文件格式、一种表示和一个 modifier，在三宿主中均可用；
  一个 20 行 Python 函数作为 modifier 出现在管线中并随帧更新。
  ——`page/tests/plugins/m5_acceptance.test.ts`：同一个插件模块经 `activate(api)` 注册 `toy` 格式、`fat` 表示与
  `height` modifier；按扩展名读出文件、表示可被查到、modifier 经 `pipeline.add_modifier` RPC（Python 走的同一路径）
  加入管线并产出列，卸载后三者全部移除。三宿主共享同一页面插件宿主：浏览器页面、VS Code 页面面板（`molvis.plugins`，
  `mountInject.test.ts`）与 Python（`Molvis(plugins=...)`）。Python 函数 modifier 见上文远程 modifier 项的真实 socket 测试。

### M6 渲染规模与质量

- [x] 基准套件（10⁵ / 10⁶ / 10⁷ 原子：加载、首帧、旋转 fps、轨迹播放 fps、内存）进 CI 并
      记录趋势。
      ——`npm run bench`（`stage-viewer/bench/`）：Playwright 打开 stage-viewer CDN 包，经公开命令
      `scene.set_trajectory` 载入合成晶格轨迹（与 Python 控制器同一路径），量加载、首帧、相机环绕 fps、逐帧
      播放 fps，以及跨源隔离下 `measureUserAgentSpecificMemory` 给出的整页内存（含 WASM 堆与 worker）。
      nightly 工作流新增 `nightly / bench` 任务（托管机无 GPU，用 SwiftShader），历史经 Actions cache
      跨次保存，`bench/history.ts` 追加并生成与上一次对比的表格写入 job summary，结果上传为产物。参考硬件
      （Apple M4，`MOLVIS_BENCH_GPU=1`）实测写入 `docs/development/benchmarks.md`：10⁶ 原子旋转 60 fps、
      播放 22.6 fps；10⁷ 原子 4.6 s 载入、旋转 33 fps。基准首次运行即抓出一处真实缺陷：原子坐标以 WASM
      视图传回 `unplacedAtoms`，WASM 内存增长使视图失效；现先拷贝坐标与颜色覆盖列。历史逻辑测试
      `stage-viewer/tests/bench_history.test.ts`。
- [x] 实例数据改为 SoA、去掉未使用矩阵、在 worker 中直接生成；持久 GPU buffer + 子区更新。
      ——impostor 着色器从不读实例矩阵，于是删掉了每实例 16 float 的 `matrix` 缓冲，绘制数改由
      `mesh.forcedInstanceCount` 给出：原子每实例 12 float（`instanceData` 中心+半径、`instanceColor`、
      `instanceStyle`，原 32），键 20 float（原 40），各属性各占一个缓冲（SoA）。`ImpostorState` 容量只留 1/8
      余量（原翻倍），GPU 缓冲按该容量常驻，`uploadBuffer` 经 `thinInstancePartialBufferUpdate` 原地更新，数组
      增长时才重建；轨迹播放只改写并上传位置缓冲，高亮只上传变化的实例段。≥10⁵ 行的原子/键全量构建交给
      compute worker（`atom-instances` / `bond-instances` 作业）：主线程按物种解析一次样式、把坐标拷出 WASM
      内存，worker 跑与小帧相同的纯数组内核（`artist/atom_instances.ts`、`artist/bond_instances.ts`），缓冲以
      transfer 交回。顺带修复：stage-viewer CDN 包此前根本不含 trajectory/compute worker（rslib 不折叠
      `new Worker(new URL(...))`，运行时 404），现作为独立 lib 产物输出；默认 viewer 在 `start()` 真正绘制后再
      `fit`，大结构不再停在半径 5 的初始相机。测试 `impostor_upload.test.ts`、`artist/atom_instances.test.ts`、
      `artist/bond_instances.test.ts`；另以 headless Chromium 草稿脚本验证 12.5 万原子 + 12.25 万键经 worker
      绘制、32 位拾取命中原子与键、选择高亮可上可撤。
- [x] 32-bit 拾取；高亮只更新变化的实例。
      ——拾取 texel 现为一个 32 位 id：`PickLayers` 每次给各可见对象的原子/键 mesh 分配连续 id 区间（`base`、
      `count`），着色器在 `#define PICKING` 下写 `base + gl_InstanceID + 1`（base 以两个精确的 16 位 float
      uniform 传入），`decodePickId` 解码、`resolve` 二分找到层与实例；单次拾取可区分约 42.9 亿个实例
      （原为 8 位层 × 24 位实例）。渲染槽位即 draw 的实例序号，于是删除了所有 `instancePickingColor`
      实例缓冲（每实例省 16 字节）。高亮按 mesh 记录变化的实例，`instanceRuns` 合并为连续段，经
      `thinInstancePartialBufferUpdate` 只上传这些段（超过 32 段时上传一个覆盖段；GPU 尚无缓冲时整体上传）。
      测试 `picker.test.ts`、`highlighter.test.ts`、`scene/object_selection.test.ts`；另以 WebGL2 草稿脚本验证
      四个着色器程序可编译链接、base 超过 2³¹ 时读回 id 精确。
- [x] 空间分块 + 剔除 + 远距 LOD。
      ——超过 `CHUNK_INSTANCES`（16384）实例的原子/键层改由 `ImpostorChunks`（`artist/impostor_chunks.ts`）
      绘制：层 mesh 保留缓冲但 layerMask 置 0，按槽位区间生成子 mesh，以 `createVertexBuffer` 偏移视图共享同一
      GPU 缓冲（零拷贝），各自带包围盒交给 Babylon 视锥剔除，随层一起启停与销毁。每帧按距离给块分配层内小数
      `alphaIndex` 实现由近到远绘制；投影半径小于 `FAR_LOD_PIXELS` 的块换用 `*_far` 材质（`#define FAR_LOD`：
      不写 `gl_FragDepth`、无描边与高光，四边形前移到球面前端）。为使块在空间上紧凑，大原子层的槽位按 Morton
      序排列（`fillAtomInstances` 的 `spatialOrder`，计数排序 O(n)），`ImpostorState` 对一一映射改存 Int32Array
      逆表而非每原子 Map。picker 渲染各块，base = 层 base + 块偏移。修复途中暴露并修复三个既有缺陷：拾取 base
      经 `setFloat` 写入时滞后一次绑定（多对象或多块共用拾取材质时命中前一个 mesh 的 id），现由
      `bindPickUniforms` 直接写入已绑定 effect；拾取纹理未设清屏色，黑色不透明背景被解码为 id 255、点空白会选中
      原子；`setAtomOpacity`、切片可见性、主题重着色把槽位当行号（原子被压缩或重排后错位），现经
      `getIndex`/`getIdByIndex`。实测（M4 GPU）：10⁷ 原子缩放到角落时 611 块中约 125–213 块活跃，固定视角
      ≈12 → ≈20 fps；全景旋转与 10⁶ 指标持平，10⁷ 播放 1.5 → 1.0 fps、内存 +76 MB（槽位映射与 Morton 取数的代价）。
      headless 验证 12.5 万原子：拾取 15 点全部回投到点击像素 1 px 内，高亮经块正确显示，远近 LOD 画面一致。
      测试 `artist/impostor_chunks.test.ts`、`artist/atom_instances.test.ts`、`impostor_index_maps.test.ts`、
      `artist/slot_rows.test.ts`、`picker.test.ts`。
- [x] 渐进累积渲染（AO、软阴影、超采样）+ 分块超大截图；修正 impostor 的 SSAO 深度来源。
      ——删除 Babylon SSAO2：它读的是 billboard 四边形的深度，看不到 impostor 光线求交出的真实球面/圆柱面。
      现由 impostor 的 `gbuffer` 材质变体（`#define GBUFFER`，不透明、无混合）把求交得到的视空间法线与视空间 z
      写入浮点 G-buffer（`render/gbuffer.ts`，按拾取层与分块绘制），`OcclusionRenderer`（`render/occlusion.ts`、
      `shaders/occlusion.ts`）从它计算一次带噪样本：12 个半球 AO 采样 + 沿抖动光方向 24 步屏幕空间光线步进的
      软阴影，核旋转与光抖动随样本序号变化。视口（`OcclusionPass`）每帧累积一个样本到逐像素滑动均值（最多 64），
      相机移动或像素深度变化时重启，作为相机首个后处理在线性空间合成；新开关 `effects.shadows`（页面 "Soft
      shadows"，旧 `graphics.shadows` 映射过来）。截图走 `captureImage`（`render/capture.ts`）：按 ≤4096 px 分块，
      每块是 Halton 抖动的 `samples` 次渲染均值（默认 4，开遮蔽时 16），强制近距 LOD；开遮蔽时每块多渲 256 px
      保护带，避免块边缘缺遮挡物产生接缝。分块投影、抖动、写回为纯函数（`render/capture_plan.ts`）。
      `snapshot.take` 与 Python `snapshot`/`capture` 新增 `samples`（1–256，仅 `axes=False`）；页面截图上限
      提到 16384。顺带修复：impostor 材质在 `onBind` 里 `setFloat`/`setMatrix` 的值要到下一次绑定才上传
      （现直接写入已绑定 effect）。实测：2627 原子团簇 AO/阴影使内部明显变暗；7680×4320 截图（4 块、
      遮蔽 + 16 样本）5.5 s、无接缝；12.5 万原子回归检查拾取仍在 1 px 内。测试 `render/capture_plan.test.ts`、
      `artist/material_factory.test.ts`、`settings.test.ts`、`commands/snapshot.test.ts`、
      `python/tests/test_snapshot.py`。
- [x] headless 在有 GPU 时使用 GPU。
      ——`python/src/molvis/headless.py` 不再强制 `--use-angle=swiftshader`：默认 `gpu="auto"` 用完整 Chromium 的
      headless 模式（`channel="chromium"`，headless shell 无 GPU 进程）并保留 `--enable-unsafe-swiftshader` 作回退；
      页面加载后探测 WebGL renderer，`browser.renderer`/`uses_gpu` 报告结果并记 INFO 日志。`gpu=True`
      遇软件渲染器（SwiftShader/llvmpipe 等）时报错并指名 renderer，`gpu=False` 保持纯 SwiftShader；
      `MOLVIS_HEADLESS_GPU=auto|1|0` 设定默认、其他值报错。测试 `python/tests/test_headless.py`，
      文档 `docs/development/headless-rendering.md`。
- 验收：10⁶ 原子旋转 ≥ 30 fps、轨迹播放 ≥ 15 fps（参考硬件写入基准说明）；
  10⁷ 原子可加载并交互；8K 截图不受纹理上限限制。

### M7 会话 v3

- [x] 项目文件保存全部用户可见状态：对象、表示层、命名选区、测量、标签、overlay、当前帧、
      wrap、设置、插件状态。
      ——`molvis.project/v3` 的 `objects` 收录场景里每个 `MolecularObject`（主对象在前）：管线行、命名选区、
      表示层、播放头 `frame`、`wrap`、可见性与根变换（四元数）；`settings` 存场景设置（网格），设备设置
      （FXAA、硬件缩放、相机速度）留在本机。`overlays` 存用户添加的 overlay 与原子标记（`{type, props, visible}`，
      加载时经 `AddOverlayCommand`/`MarkAtomCommand` 在绘制后重建，标记按原子 id 重新定位）；modifier 画出的
      overlay 以 `overlayManager.add(o, {derived: true})` 标记、不保存，由管线重建。测量从 Measure 模式里拆出：
      `app.measurements`（`stage/src/measure/measurements.ts`）按原子 id 持有距离/角/二面角，每帧按画布位置
      重新测量，离开模式后仍显示（`MeasurementView` 画虚线与数值），加载新结构时清空；项目存原子与显示格式，
      加载时重新测量。插件经 `api.project.register({id, save, restore})`（宿主加 `plugin.<id>.` 命名空间，
      stage `registerProjectState`）把 JSON 状态存入 `plugins`，加载最后调用每个 provider 的 `restore`（项目
      无对应状态时传 `undefined`），未加载插件的状态警告后跳过。整份文档在替换场景前校验：任一对象、overlay、
      测量或插件段落非法时抛出带路径的错误、场景不变。页面可直接打开 `.molvis.json`。顺带修复：加载时后续
      数据源经 `addDataSource` 再次自动挂 Draw（重复绘制）；无 label 的原子标记也会创建全屏 GUI 纹理（现按需
      获取）。测试 `stage/tests/project/project_{objects,overlays,measurements,plugin_state,file}.test.ts`、
      `stage/tests/measure/measurements.test.ts`、`page/tests/plugins/vocabulary_api.test.ts`。
- [x] modifier 以稳定类型 id + 各自 schema 版本保存，不再按显示名还原；提供逐 modifier 迁移。
      ——每个 modifier 类声明 `static readonly TYPE`（`slice`、`create-bonds`…），`Modifier.typeId` 只读取本类自有的
      TYPE（子类漏写时报错而不是冒充父类）；`ModifierRegistry` 以类型为键（`register({type,name,category,factory})`、
      `byType`/`byName`/`types()`），旧显示名以 `legacy: true` 条目保留供 RPC 与 state-sync 解析，同名不同类型
      注册时报错。`ModifierSchema.migrations` 给出逐版本升级函数，`schemaVersion = 1 + migrations.length`，
      `migrateParams` 从保存版本逐步升级，较新版本的记录宽松恢复并警告。项目格式升为 `molvis.project/v3`：
      每行存 `type`、`version`、`name`（仅用于提示）、独立的 `highlightColor` 与参数；`upgradeProject`
      （`project/migrate.ts`）在替换场景前整体校验并升级 v1/v2，v2 的显示名经冻结的 v2 名称表映射为类型，
      所以之后改显示名也不影响旧文件；无参数的旧曲面名取其预设参数。插件 modifier 以命名空间 kind 作为
      typeId（宿主写在实例上，取代原先的私有标记）。`pipeline.list`/`pipeline.available_modifiers` 与 Python
      `ModifierInfo`/`AvailableModifier` 带出 `type`。修复三个既有缺陷：画布手选的 `SelectModifier` 与加载器的
      `BondColumnRemapModifier` 没有注册项，保存后重开被静默丢弃（键随之断开）；auto-attach 遍历时把旧名
      "Create isosurface" 当成另一种类型，网格文件会挂上两个 Isosurface（现按类型去重、只遍历规范条目）。
      测试 `pipeline/modifier_types.test.ts`、`project/project_types.test.ts`、`pipeline/auto_attach.test.ts`、
      `python/tests/test_pipeline_rpc.py`；约定见 `.agents/skills/molvis-data-flow/references/project-files.md`。
- [x] 大数据源以引用（路径 / URL / mrec）保存，可选内嵌。
      ——`DataSource.reference`（`{kind: "url"|"path", location, format, section?}`）记录数据从哪里可以再读一次，
      由加载入口设置：`loadFileContent`/`loadMrecSource` 末参与 `loadFileStream` 的 `reference` 选项一路传到
      `replaceScene`/augment 建出的数据源；mrec 存储的 frame 与 trajectory 两个分段各自带 `section`；extend（拼接）
      不带引用。有引用的数据源默认只存引用、`frames` 为空，`serializeProject(app, {embed: true})` 同时内嵌帧
      （页面导出对话框在场景含引用数据源时给出该选项）；内嵌副本保留引用，再存仍按引用。编辑过的数据
      不再是文件内容：`Trajectory.replaceFrame` 记下 `edited`，引用随之失效、改为内嵌。加载时
      （`project/source_reference.ts`）在动场景之前读入所有仅存引用的数据源：URL 直接 fetch，路径交给
      `hydrateProject(app, doc, {readSource})`，同一位置只读一次；读不到的全部列在一条错误里，场景不变。
      解析复用加载时的读取器（文本/二进制格式、mrec zip 或目录）。页面从链接（`?url=`/`?pdb=`）打开的结构
      记录 `url` 引用；浏览器里拖放或选择的文件无法再读，照旧内嵌。测试
      `stage/tests/project/project_references.test.ts`（存引用、可选内嵌、URL 回读、宿主读路径、缺失列名且场景
      不变、编辑后改内嵌、非法引用）、`page/tests/lib/open-structure.test.ts`。限制：VS Code 与 Python 宿主尚未
      提供 `readSource`，故不设路径引用（否则存出的项目无处可开）；引用回读走整读，不进流式 worker。
- 验收：任意会话保存→重开→截图像素级一致（容差内）；重命名 modifier 显示名不影响旧文件。
  ——已验收。像素：用已发布页面的真实 UI（Playwright 驱动构建后的 page，SwiftShader）打开 `?url=` 结构、
  旋转缩放相机、在 Measure 模式量一段 C–C 距离后回到 View，经“Export project”下载，刷新后经“Open
  structure”打开该项目：数据源按 URL 引用重新取回（项目内 0 帧），隐藏页面 UI 后两张画布截图逐像素
  完全一致（878×767，最大通道差 0）。状态层面 `stage/tests/project/project_roundtrip.test.ts`：含两个对象、
  三帧轨迹播放头、wrap、Slice、命名选区、表示层、变换与可见性、arrow overlay、原子标记、距离与角度测量、
  网格设置与插件状态的会话，保存→打开→再保存得到同一文档。该测试暴露并修复了三处：重开后 modifier
  id 被重新分配（Python 按 id 访问 modifier，重开后会指向别的条目）——新增 `Pipeline.restoreEntry`
  按保存的顺序与 id 恢复；按能力重新定位导致用户调整过的顺序丢失；内嵌数据源的 `sourceType`
  "empty" 被改写为 "backend"。显示名：`project_types.test.ts` 的“restores by type when the display name has
  changed”与 v2 冻结名称表。

## 4. 贯穿原则

1. **内核唯一**：分子语义与算法只在 molrs 实现一次，经 WASM / Python 绑定共享；
   molvis 的 TS 只做编排与呈现。
2. **一个动作，一个注册项**：UI、命令面板、RPC、Python、撤销都从同一命令定义派生。
3. **身份稳定**：用户看到的原子、选区、对象在编辑、隐藏、跨帧时不改变身份。
4. **数据单向流动**：管线是纯变换，状态由拥有者持有，网格永远是派生物。
5. **失败可见**：不吞异常、不返回静默空结果；错误带定位。
6. **可量化**：性能与正确性以测试和基准守护，而不是口头约定。
7. **内容走扩展**：新算法、新格式、新表示优先以插件或 molrs 模块形式接入，不再修改闭合 union。

## 5. 验收任务集（端到端）

| #   | 任务                                                                                                        | 依赖     |
| --- | ----------------------------------------------------------------------------------------------------------- | -------- |
| T1  | 下载 PDB 条目，蛋白 cartoon（按链着色）+ 配体 sticks + 口袋 5 Å 内残基表面，保存会话、重开一致              | M1 M2 M7 |
| T2  | 选择 `byres (within 5 of (res_name LIG) and not res_name LIG HOH)`，命名为 pocket，在 Python 中取回同一选区 | M1 M2 M4 |
| T3  | 10⁶ 原子 LAMMPS 轨迹：改末级着色参数不重算上游；播放流畅；拾取任意原子正确                                  | M3 M6    |
| T4  | 用 Python 函数写一个 modifier，结果作为逐原子属性驱动着色，随帧更新                                         | M3 M5    |
| T5  | 第三方插件新增一种格式与一种表示，在 Web、VS Code、Jupyter 中都可用                                         | M5       |
| T6  | Agent 通过 `rpc.describe` 发现命令、执行 T1 的前半，人用命名选区反馈，agent 完成剩余并可整体撤销            | M4       |

## 6. 非目标

- 不在前端实现新的计算方法；方法属于内容，进 molrs 或插件。
- 不复刻 PyMOL/OVITO 脚本语言；脚本入口是 Python（molpy/molvis）与 RPC。
- 不做桌面原生安装包；所有宿主共享浏览器渲染栈。
- 不为旧项目格式与旧 API 保留兼容层（1.0 之前），重命名一次改完所有调用方。

## 7. 执行约定

- 每个里程碑开始前重新核对本文 `path:line` 证据；与代码不符时先更新本文。
- 跨仓库改动先在 molpy 落地并通过其 gates，再改 molvis；本地开发经
  `file:../../molpy/molwasm/pkg` 联动，发布前由 `check:molrs-release` 把关。
- 每个 PR 附对应包的单元测试；本地运行 biome + typecheck，重测试交给 CI。
- 行为变化时同步更新 `docs/` 与 `.agents/skills/` 中的当前契约。
- molvis 与 molpy 的所有提交都在各自的 `dev` 分支上，不另开分支。
- 不向任何远端推送、不打 tag，除非用户明确要求。
- 完成一个复选项就在本文勾选，并在 commit message 中引用里程碑编号（如 `M2`）。
