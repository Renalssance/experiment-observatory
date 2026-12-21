# Experiment Observatory · 实验观测台

把散落在运行目录里的日志、评估结果和报告放到同一个本地网页。沿着实验血缘找到一次改动，点进具体运行检查曲线，再回到报告核对结论。已有 JSON 或 JSONL 日志可以直接接入，无需重新训练。

[启动演示](#quickstart) · [交给 AI](#ai) · [合并 GitHub 更新](#upgrade) · [页面导览](#pages) · [接入实验](#data) · [数据协议](docs/PROTOCOL.md) · [配置图表和摘要](#yaml) · [排查问题](#troubleshooting) · [开发与验证](#dev)

![运行监控中展示验证准确率、训练损失、两组对比和混淆矩阵](docs/screenshots/run.png)

上图来自内置的**模拟数据**。两组分类模型都运行到第 100 步，验证准确率分别为 90.00% 和 91.89%。顶部摘要和曲线展示当前运行。“末次验证准确率”条形图右上角注明“整个实验”，可对比两个方案。右下角矩阵按真实类别分行、预测类别分列。

<a id="quickstart"></a>
## 启动演示

准备 Git 和 Python，以下步骤用 Python 3.12 验证。前端资源已随仓库提供，运行服务只需安装 [requirements.txt](requirements.txt) 中的 PyYAML。

```sh
git clone https://github.com/Renalssance/experiment-observatory.git
cd experiment-observatory
```

**Windows PowerShell**

先用 `py -3.12 -V` 确认 Python 可用。如果 `python` 指向 Microsoft Store 占位符，创建环境可能静默退出并返回 9009。用 `Get-Command python, py` 检查路径。若没有 `py`，用已安装解释器的完整路径执行 `-m venv .venv`。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Get-NetTCPConnection -State Listen -LocalPort 8791 -ErrorAction SilentlyContinue
.\.venv\Scripts\python.exe server.py --demo --port 8791
```

**macOS / Linux**

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py --demo --port 8791
```

打开 [分类运行页](http://127.0.0.1:8791/runs/classifier-tuned)，应看到验证准确率 **91.89%** 和训练损失 **0.210**。再打开 [延迟评估](http://127.0.0.1:8791/runs/latency-batch)，它在第 50 步中止，用来演示如何区分失败运行的最后一次采样和完成结果。

服务只监听 `127.0.0.1`。若端口已有监听，先检查 [服务状态](http://127.0.0.1:8791/api/health)，复用自己的演示或改用其他 `--port`。指定 `--port 0` 可自动分配端口，按终端输出访问。演示在临时目录生成三个实验、六次运行和一个组合汇总。按 Ctrl+C 退出后会清理目录。Windows 演示使用一个后台 Python 进程管理本次临时目录，单独终止服务器后也会清理。整棵进程树被强制结束或断电时仍可能残留目录。

<a id="ai"></a>
## 把部署、适配、升级和日常检查交给 AI

把下面任一段复制给能访问项目目录、终端和浏览器的编程助手。使用真实实验时，先把尖括号里的内容换成自己的路径或 ID。如果使用外部 AI 服务，先确认哪些日志可以提供给它。

### 1. 在我的电脑上部署并验收

```text
请在本机部署 https://github.com/Renalssance/experiment-observatory 。
如果已经有仓库，先检查工作区，保留我的改动。阅读 README，在仓库内创建或复用
虚拟环境，安装 requirements.txt。Windows 先用 Get-Command 和 py -3.12 -V 核实真实解释器。
用 Get-NetTCPConnection（Windows）或 lsof / ss 检查端口 8791，空闲时启动 --demo，只监听本机。
如端口已占用，先检查 /api/health，复用同一个演示或选空闲端口，不要结束其他服务。
打开 /runs/classifier-tuned，核对 91.89%、0.210、两条曲线和混淆矩阵。
再打开 /runs/latency-batch，确认它标记为失败，末次采样是第 50 步、33.28 ms。
检查曲线中间步读数、/lineage、/experiments/classification、/recent、/roadmap 和 /history/classification。
把实际访问链接、启动命令、停止方式和验收结果发给我。
```

### 2. 适配我的训练项目和数据集

```text
观测台目录是 <仓库路径>，实验日志位于 <结果目录>，数据集是 <数据集名>。
先读 docs/PROTOCOL.md。请只读抽查已完成、失败或中断、运行中各一条（如有），列出每个指标的文件、字段、
数据划分、单位、步数和选择检查点的依据。不要读取密钥、移动权重或重启训练。
先判断现有目录能否直接接入。格式不兼容时，在独立目录写可重复执行的转换脚本，
保留原始日志和运行 ID。不要把缺失值补成 0，也不要把验证集结果当成测试结果。
核对 experiment.json 的 parents、date、研究问题和汇总口径，手写结论需注明指标来源和完成状态。
核对 selected_step、test_step、class_iou 及 resume_from.run_id / step_mode。只同步变化文件。
按现有 charts.yaml 分别注册顶部摘要和下方图表，只修改这个数据集的配置。
先运行 validate.py，再用相同的 --root 和可选的 --studies 启动本机服务。
检查血缘、实验详情、最近更新、研究路线和档案，用浏览器对照原始日志核对首末点、
测试卡的显示条件和缺数据占位。最后列出修改文件、访问链接和仍缺少的字段。
```

### 3. 查一次运行，比较两组结果

```text
打开 <观测台地址>，从 /lineage 找到 <实验ID> 的上游，比较 <运行A> 和 <运行B>。
先检查是否失败、中断或心跳超时，再核对数据划分、种子、预算、指标方向和检查点。
未完成运行的采样须单列。列出共同步数下的指标和各自末次
采样，分别注明运行状态和单位。准确率差用百分点，延迟差用毫秒。
从 /history/<实验ID> 核对报告与原始记录。给出简短结论、证据链接和不能比较的项。
只读检查，不修改实验、隐藏运行或启动新任务。
```

### 4. 注册图表、接入记录器与排查异常

以下三个任务可单独复制。

```text
请参照 docs/charts.example.yaml，只为 <数据集> 配置 charts.yaml。核对有测试和无测试的
各一条运行，确认字段、split、单位、精度与缺失策略。刷新运行页，验证顶部摘要、
多曲线同一步读数与无数据占位，切换到其他数据集确认没有残留卡片。
```

```text
请按 docs/PROTOCOL.md 在 <训练脚本> 接入 Recorder，写入 <输出目录>。
记录运行 ID、配置、训练与评估日志、检查点来源、心跳和最终状态。异常时保留原因并重新抛出。
用短任务验证运行中、已完成或失败时的进度和数值。不要改写历史结果。
```

```text
请只读排查 <地址> 的 <异常现象>。先查监听进程和 /api/health，再检查 /api/runtime、
/api/runs/<运行ID> 的 warnings、/api/experiments/<实验ID> 和 validate.py 的输出。
对照源日志核实步数、单位、心跳及 YAML 键。说明根因和最小修复，不修改训练数据。
```

<a id="upgrade"></a>
### 5. 合并 GitHub 更新，保留我的项目适配

如果你已改过图表、日志转换脚本或监控台源码，升级前先把下面整段交给 AI。填入旧版监控台路径和原来的启动命令，去掉命令中的密钥。用 ZIP 下载的旧版也适用。默认在新目录验收，原目录仍可启动旧版。

```text
请把 https://github.com/Renalssance/experiment-observatory 的最新 main 合并到我已适配的本地监控台，
实际完成冲突处理、适配迁移和验收。旧版目录是 <监控台路径>，原启动命令是 <启动命令>。
仓库外的适配器或配置位于 <路径，没有则填无>。如我指定了版本标签，请以该标签为准。

1. 先记录旧版基线。确认 Git 仓库根目录、当前分支、提交和远端，检查已暂存、未暂存、
   未跟踪及被忽略的本地配置。列出我的定制项，记录代表性运行的 ID、状态、评估步和指标原值。
   不读取密钥，不改写原始日志、权重和实验档案，不停止现有服务或训练，不向远端推送。

2. 隔离升级。核实官方仓库地址后用 git fetch 获取目标提交，记录提交号。若 origin 是我的
   Fork，保留原远端，用官方地址单独获取更新。用 git worktree add -b 从本地 HEAD
   建立独立升级分支和新目录。新工作树不会自动带入未提交文件，请逐项迁入本地改动，
   核对后仅将适配代码和可提交配置做成本地提交，排除实验数据、密钥、虚拟环境和缓存。
   私有配置和外置脚本单独备份，在副本上适配。不要直接在旧目录 pull、覆盖、清理或硬重置。
   若旧版来自 ZIP 或缺少共同祖先，在独立目录取得新版。能定位原版时先比较原版与本地版，
   再逐项移植定制。无法确定来源的差异要标出，不要强行合并无关历史。

3. 有共同历史时，在升级分支用 git merge --no-ff --no-commit 合并已核实的目标提交。
   逐处比较共同祖先、本地改动和上游改动，保留新版修复，把我的业务逻辑迁到新版接口。
   不要整批选择 ours 或 theirs。
   charts.yaml 按数据集、实验和卡片键合并，保留自定义字段、顺序、单位、精度和隐藏条件，
   兼容新增默认项，检查重复键。即使 Git 没报冲突，也要对照新版 README 和数据协议，
   核对转换脚本、启动参数、运行 ID、验证与测试划分、检查点、续训步数和心跳。
   能从代码和样例判断的冲突直接解决。若两种解释会改变科研指标含义，先完成其他部分，
   列出冲突文件、两种口径和各自影响，向我确认后再处理该项。

4. 逐个暂存已解决的文件，确认 git ls-files -u 无输出，检查冲突标记并运行 git diff --cached --check。
   用独立虚拟环境安装新版依赖。
   运行 python -m unittest discover -v、node --test preview/test_preview.cjs 和 python validate.py。
   将原 --root 和可选的 --studies 转为绝对路径，传给校验器和新服务。重新转换时只写入新输出目录，
   并用新输出目录进行校验和对比。
   用 127.0.0.1 的空闲端口启动新版，先测演示，再用同一批项目样例对比新旧版。
   核对运行数量、指标原值与显示单位、曲线首末点、续训衔接、图表、血缘、详情和档案。
   选一条已完成运行和一条中断或运行中的记录（如有），解释差异，修复回归后重测。

5. 验收通过后，在升级分支保存合并结果，给出版本号、冲突处理清单、迁移文件、
   新旧结果对照、新版目录和可直接执行的启动、切换与回退命令。若有未解决冲突或验收失败，
   保留旧版运行方式，明确列出阻塞项，不要覆盖旧目录或宣称升级成功。
```

<a id="pages"></a>
## 页面导览

| 页面 | 适合回答的问题 |
| --- | --- |
| [实验血缘](http://127.0.0.1:8791/lineage) | 这一版从哪次实验演化而来？按时间或主线筛选，点击省略号查看折叠分支。 |
| [运行监控](http://127.0.0.1:8791/runs) | 指标在哪一步发生变化？按运行 ID 搜索，切换曲线、运行图件和配置记录。 |
| [实验详情](http://127.0.0.1:8791/experiments/classification) | 这次改了什么？查看目的、主要指标、上游、运行明细和逐种子对照。 |
| [最近更新](http://127.0.0.1:8791/recent) | 最近哪个研究问题有新结果？区分已完成结果和中断前的采样。 |
| [研究路线](http://127.0.0.1:8791/roadmap) | 哪些实验回答同一问题？按日期、血缘、样本范围或类型筛选。 |
| [实验档案](http://127.0.0.1:8791/history/classification) | 结论有哪些证据？在同一页阅读报告，查看图件、表格和记录。 |

### 追踪改动与结果

| 实验血缘 | 实验详情 |
| --- | --- |
| [![实验血缘画布与缩放工具](docs/screenshots/lineage.png)](docs/screenshots/lineage.png) | [![实验目的、结果与运行明细](docs/screenshots/experiment.png)](docs/screenshots/experiment.png) |

在血缘页选择终点可查看推荐主线，也可指定起点、切换直接上游。相邻实验以浅色保留，悬停可预览。进入分支后按 Esc 或后退返回。大图可拖动缩略图蓝框定位，或输入 12% 到 250% 的缩放比例。回车确认，Esc 取消。

切换“按时间”时，近 7 天无实验会自动扩大至近 30 天，再无结果则定位到最近一次实验。手动选择的日期范围会保留。在运行页悬停或触摸曲线可读取最近采样步，键盘聚焦后用左右键逐点查看，Home / End 跳到首末点，Esc 收起。抽样图只能读到保留的点。

### 浏览研究进展和证据

| 研究路线 | 最近更新 |
| --- | --- |
| [![按研究问题组织的实验列表](docs/screenshots/roadmap.png)](docs/screenshots/roadmap.png) | [![最近结果与失败状态](docs/screenshots/recent.png)](docs/screenshots/recent.png) |

<details>
<summary>展开实验档案截图</summary>

![分类报告、结果表和图件附件](docs/screenshots/archive.png)

</details>

<a id="data"></a>
## 接入自己的实验

以下命令假定当前目录是仓库根目录，并已激活虚拟环境。也可以像上面的演示一样使用虚拟环境中 Python 的完整路径。

```sh
python validate.py --root results --studies studies
python server.py --root results --studies studies --port 8790
```

`--root` 必须是已有目录。只有运行日志时可以省略 `--studies`。若所有运行都已放进实验目录，可创建一个空的 `results` 作为 `--root`。服务从文件中读取记录，运行页默认每 3 秒检查更新。自动刷新可关闭，在读取上一次请求期间不会重复发起同一轮刷新。

```text
results/
  quick-check/                 # 独立运行，目录名为运行 ID
    run.json
    status.json
    val.jsonl
studies/
  research-route.json          # 研究问题与实验 ID 的映射
  rank-v1/
    experiment.json
    REPORT.md
    comparison.csv             # 可选，供整个实验的条形图使用
    runs/
      attempt-01/
        run.json               # 这里用文件中的 id 作为运行 ID
        train.jsonl
        val.jsonl
        status.json
```

### 一条可复现的接入示例

下面三个文件就能登记实验、运行和指标。每个运行 ID 应在整个观测台中唯一。未手写汇总时，实验详情和最近更新会从运行记录提取状态、指标、来源运行和评估步。完整字段、续训、状态枚举和汇总规则见[数据协议](docs/PROTOCOL.md)。更多组合样例见 [demo.py](demo.py)。

**`studies/rank-v1/experiment.json`**

```json
{"id":"rank-v1","name":"检索基线","dataset":"my-search","parents":[],"purpose":"检查召回率和延迟","primary_metric":"recall_10","date":"2026-12-01"}
```

**`studies/rank-v1/runs/attempt-01/run.json`**

```json
{"id":"rank-cpu-01","experiment_id":"rank-v1","host":"cpu","status":"COMPLETED","seed":42}
```

**`studies/rank-v1/runs/attempt-01/val.jsonl`**

```jsonl
{"step":0,"split":"dev","metrics":{"recall_10":0.71,"p95_ms":15.8}}
{"step":10,"split":"dev","metrics":{"recall_10":0.84,"p95_ms":12.4}}
```

打开 [该运行](http://127.0.0.1:8790/runs/rank-cpu-01)。默认配置自动发现数值字段。下面的 YAML 示例会把最后一次验证显示为 **84.00%** 和 **12.4 ms**。

- **血缘与研究问题**。在 `parents` 中填写直接上游实验 ID。`studies/research-route.json` 可写成 `{"questions":[{"id":"quality","title":"怎样提高召回率？","studies":["rank-v1"]}]}`。报告和说明放到实验目录的 `REPORT.md`、`SPEC.md`。
- **训练与评估**。每条 JSONL 记录单独占一行，`step` 和指标用数字。既支持 `{"step":10,"loss":0.21}`，也支持上面的 `metrics` 嵌套格式。`status.json` 可保存 `status`、`validation`、`selected_step`、`test` 和 `test_step`。指定最终评估后，摘要可能对应较早的选中步数。测试记录用 `split: test` 或独立的 `test.json`。
- **读取范围**。训练历史超过 10,000 条有效记录时按固定步幅抽样，保留首末点并注明步幅。评估和遥测各读取最近最多 8 MB、5,000 行。目录索引按文件变化复用缓存，运行详情按需加载。
- **写入范围**。页面可编辑实验元数据。运行列表的删除操作只将运行隐藏，可以撤销，原始训练日志保留。若要试用编辑或隐藏功能，请先使用演示目录。
- **Windows 增量同步**。适配器可用 `from recorder import atomic_json` 导入写入函数，再调用 `atomic_json(输出路径, 字典)`。它跳过内容未变化的 JSON，使用同目录临时文件和 `os.replace` 替换，遇到 `PermissionError` 会按 20、40、80、160 毫秒间隔重试。仍失败时保留原文件并抛出异常。

<a id="yaml"></a>
## 通过 YAML 自定义运行页

[分类、分割和检索模板](docs/charts.example.yaml)可直接复制。先在独立文件里调整数据集名和字段，用 `python validate.py --root results --studies studies --charts docs/charts.example.yaml` 校验，再合并到服务实际使用的 `charts.yaml`。

编辑仓库根目录的 [charts.yaml](charts.yaml)，保存后在运行页点击“刷新”。无需重新训练或重启服务。以下片段展示两个配置区的层次，合并到现有的同名映射里即可，避免重复定义顶层键。

```yaml
summaries:
  datasets:
    my-search:
      quality: {source: validation, field: recall_10, title: Recall@10, unit: fraction, show_step: true}
      delay: {source: validation, field: p95_ms, title: P95 延迟, unit: ms, precision: 1}
      test: {source: test, field: recall_10, title: 测试召回率, unit: fraction, hide_without_record: true}

datasets:
  my-search:
    recall: {type: validation, field: recall_10, title: 验证召回率, unit: fraction}
    latency:
      type: line
      title: P95 延迟
      note: 毫秒
      series:
        - {source: val, split: dev, field: p95_ms, label: 开发集}
```

### 配置如何生效

| 范围 | 顶部摘要 | 下方图表 |
| --- | --- | --- |
| 未匹配数据集的原生运行 | `summaries.defaults` | `defaults`，`type: auto` 自动发现数值曲线 |
| 数据集完整清单 | `summaries.datasets.<名称>` | `datasets.<名称>` |
| 单个实验的覆盖项 | `summaries.experiments.<实验ID>` | `experiments.<实验ID>` |

数据集名依次取自运行的 `run.json`、运行配置和实验的 `experiment.json`，忽略大小写、空格、连字符和下划线。注册一个数据集后，对应清单按书写顺序替换默认项。实验覆盖按键完整替换同名卡片，新键排在末尾。内置示例包含 CIFAR-10、Tiny ImageNet、PASTIS-HD 和三种演示任务。

- **摘要**用 `source` 选取 `validation`、`test`、`train`、`train_diag`、`telemetry`、`monitor`、`status`、`config` 或 `run`。`progress` 与 `memory` 显示进度和显存。`field` 可以是按优先级排列的候选字段列表。`precision` 指定小数位数，`show_step` 显示记录的步数与轮次。
- **单位**用 `fraction` 将 0–1 小数转为百分数，`percent` 表示值已是百分数，差值条形图可用 `pp` 表示百分点。摘要还可直接填写 `ms`、`GiB` 等单位。不要对 91.89 这样的百分数再次乘 100。
- **缺失值**。已注册的卡片缺少有效数据时显示“暂无数据”。`hide_without_record: true` 在没有相应记录时隐藏摘要卡，`hide_if_missing: true` 在缺少具体值时隐藏。合法的零值仍会显示。YAML 语法错误时页面会提示，并尽可能沿用本次启动后的上一次有效配置。

### 图表类型

| `type` | 数据来源和用法 |
| --- | --- |
| `loss`、`validation` | 训练损失和验证指标，支持继承步数标记。验证图可用 `field` 指定指标。 |
| `line` | 多条曲线，`series` 中指定 `source`、`field`、`label` 和可选的 `split`。来源可选 `train`、`val`、`train_diag`、`telemetry`。 |
| `test` | 测试点和各场景条形图，多个测试步可显示曲线。读取 `test.json` 或已记录的测试评估。 |
| `bars` | 读取实验目录的 CSV，`labels` 中的列组合为标签，`field` 指定数值列。仅在 `--studies` 下的实验运行可用。 |
| `matrix` | 测试记录中的 `confusion_matrix` 或运行 JSON 中的 `matrix` 方阵，按真实行、预测列排列。也支持实验 CSV，用 `match` 选组，`category` 和 `pred_0` 等列从 0 编号。 |
| `image`、`class_iou` | 运行目录中的 PNG、JPEG 图片，或验证记录中的 `class_iou` 数组。 |

`wide: true` 可让图表占据整行。`file` 只写对应目录中的文件名。跨运行对比请同时标明实验范围和比较条件，特别是不同种子、预算或中断步数。

<a id="troubleshooting"></a>
## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| Windows 没有生成虚拟环境 | 查看 `$LASTEXITCODE` 和 `Get-Command python`，用 `py -3.12` 或真实解释器路径重试。 |
| 启动失败或访问到旧服务 | 检查监听端口和 `/api/health` 中的 `demo`、`runtime_index`，必要时改用 `--port 0`。 |
| 实验没出现或不在最近更新中 | 检查实验 ID、目录、`research-route.json` 分组及日期。已有分组时每个问题只显示最近一项。 |
| 运行显示待确认或心跳超时 | 查看 `monitor.json` 的 Unix 秒时间和时钟偏差。请勿给已停止的历史任务伪造心跳。 |
| 数字为空或类别图缺失 | 检查运行 API 的 `warnings`，对齐 YAML 字段、划分、单位和选中步，确认同一步验证记录有 `class_iou` 数组。 |
| 续训曲线错位 | 核对全局唯一 ID、检查点步数和 `step_mode`，稀疏日志请显式填写计数方式。 |
| 适配器出现 WinError 5 | 跳过未变化文件，用短暂重试处理并发读取。持续失败时检查权限与文件占用。 |

<a id="dev"></a>
## 记录器、远端快照与开发

<details>
<summary>从训练程序写入心跳和遥测</summary>

从仓库根目录运行 Python，或将仓库根目录加入训练程序的模块搜索路径。记录器维护 `monitor.json` 和 `telemetry.jsonl`。训练和评估曲线由实验程序写入各自的 JSONL 文件。

```python
from recorder import Recorder

recorder = Recorder("results/latency-cpu", {"device": "cpu"})
try:
    recorder.update(step=1, phase="benchmark", latency_ms=12.4)
except BaseException:
    recorder.close("FAILED")
    raise
else:
    recorder.close("COMPLETED")
```

</details>

<details>
<summary>读取远端实验快照、导出档案</summary>

指定 `--live-study latency` 可读取 `studies/latency/live.json`。若快照位于远端，先在本机配置 SSH 别名和主机指纹。把密钥留在本机的 SSH 配置中。

```sh
python server.py --root results --studies studies --live-study latency --live-ssh lab-server /path/to/live.json
```

单独执行 `python history.py studies experiment-archive.zip` 可导出档案。分享前检查报告和附件内容。

</details>

<details>
<summary>代码结构、测试与图标构建</summary>

| 路径 | 职责 |
| --- | --- |
| `server.py`、`runtime.py`、`store.py` | 本机 HTTP 服务、运行索引和日志读取 |
| `charts.py`、`charts.yaml` | 解析配置、匹配数据集和实验、读取摘要和图表数据 |
| `experiments.py`、`inventory.py`、`history.py`、`live.py` | 实验登记、目录缓存、档案与快照 |
| `recorder.py`、`demo.py` | 训练端记录器和确定性演示数据 |
| `preview/`、`static/` | 页面外壳、研究视图与运行监控 |

```sh
python -m unittest discover -v
node --test preview/test_preview.cjs
```

修改 `build-icons.mjs` 或 `icon-motion.mjs` 后，运行 `npm ci` 和 `npm run build` 重新构建本地 Kubai 图标及动效。旧目录版用户请改用 `python server.py` 与 `from recorder import Recorder`，已有结果和实验目录仍可沿用。

</details>
