# 实验观测台使用指南

[返回项目首页](../README.md)

以下命令均在观测台仓库根目录执行，首次下载仓库的步骤除外。

[启动演示](#quickstart) · [页面导览](#pages) · [接入实验](#data) · [配置图表](#yaml) · [HTML 报告](#html) · [交给 AI](#ai) · [合并 GitHub 更新](#upgrade) · [常见问题](#troubleshooting) · [开发与验证](#dev)

<a id="quickstart"></a>
## 启动演示

准备 Git 和 Python，以下步骤用 Python 3.12 验证。前端资源已随仓库提供，运行服务只需安装 [requirements.txt](../requirements.txt) 中的 PyYAML。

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

服务只监听 `127.0.0.1`。下方链接使用端口 `8791`。如果端口已被占用，可查看[服务状态](http://127.0.0.1:8791/api/health)。`demo` 和 `read_only` 均为 `true` 时可复用该演示。也可以用 `--port 0` 自动分配端口，按终端输出替换链接中的端口。

### 用演示数据核对结果

1. 打开[实验总览](http://127.0.0.1:8791/)。应看到 **3 项实验、6 次运行、2 个研究问题**。演示任务均已结束，正在运行为 0。运行监控的 7 条记录包含 1 条组合汇总，首页统计可见运行次数时会排除它。
2. 打开[图像分类运行](http://127.0.0.1:8791/runs/classifier-tuned)。第 100 步的验证准确率为 **91.89%**，训练损失为 **0.210**。点击验证准确率曲线的「对比运行」，两条曲线的末值分别为 **90.00%** 和 **91.89%**，相差 **1.89 个百分点**。
3. 打开[批量推理](http://127.0.0.1:8791/runs/latency-batch)。这次运行标记为失败，第 50 步的 **33.28 ms** 是中止前的末次采样。
4. 在[研究路线](http://127.0.0.1:8791/roadmap)找到「图像分类」，点击「实验档案」列的「档案」，可在实验报告中核对两组准确率。

演示在临时目录生成模拟数据。按 Ctrl+C 退出后会清理目录。Windows 使用独立的后台 Python 进程管理临时目录，单独终止服务器后也会清理。整棵进程树被强制结束或断电时仍可能残留目录。

<a id="pages"></a>
## 页面导览

侧栏有四个入口。桌面端点击左上角按钮可折叠成一列图标，浏览器会记住选择。实验总览和实验血缘在桌面端单屏显示，运行监控的列表和详情可分别滚动。

| 想做什么 | 从哪里开始 | 下一步 |
| --- | --- | --- |
| 看当前任务和近期结果 | [实验总览](http://127.0.0.1:8791/) | 点击运行查看曲线，点击近期实验查看详情，点击有记录的日期筛选实验。 |
| 追踪一次改动 | [实验血缘](http://127.0.0.1:8791/lineage) | 按研究问题筛选，点击节点进入实验详情，再点击运行 ID 查看采样。 |
| 看研究结论和原始证据 | [研究路线](http://127.0.0.1:8791/roadmap) | 点击问题标题查看关联实验，点击表格最右侧的「实验档案」列打开对应报告或附件。 |
| 比较同一实验的多次运行 | [运行监控](http://127.0.0.1:8791/runs) | 搜索实验名或运行 ID，在指标曲线上点击「对比运行」。 |

### 实验总览

- **正在运行**最多预览两条活跃记录，更多记录可通过「查看全部」进入运行监控。没有活跃记录时显示「无正在运行的实验」。心跳超时和状态待确认的运行可在运行监控的「异常」中查找。
- **近期实验**按更新时间从新到旧排列，排除正在运行的实验。热力图按实验的登记日期 `date` 计数，默认自动调整周数，也可固定为近 8、16 或 26 周。点选日期可查看当天的全部实验，再次点选或点击「返回近期」可取消筛选。两种列表都能翻页，桌面端每页行数随可用高度调整，窄屏每页最多五项。未登记日期的实验仍计入累计实验数。
- **研究进展**展示最近有实验更新的三个问题。点击问题标题查看关联实验，点击下方实验名查看详情。

### 实验血缘与详情

先用「研究问题」筛选主线。浅色节点保留来自其他问题的上游依赖。「查看研究问题」打开该问题的结论和关联实验，问题详情中的「查看血缘」可以返回对应的图。选择「全部血缘」可查看完整关系。

- **按时间**默认从近 7 天开始。没有实验时会扩大到近 30 天，再无结果则定位到最近一次实验。手动选择的日期范围会保留。
- **路径追溯**用于查看自定义路径。只选终点即可自动追溯，也可指定起点、交换两端或切换上游分支。「退出追溯」会恢复原筛选和画布位置。按 Esc 可逐层关闭选择框、返回上级分支、退出追溯。
- **画布与详情**可拖动缩略图蓝框平移，在右下角输入 12% 到 250% 的缩放比例。点击实验节点进入[实验详情](http://127.0.0.1:8791/experiments/classification)，查看实验目的、关键改动、指标来源和各次运行结果。

### 研究路线与实验档案

在「研究问题」中，每组默认显示最近三项实验，可展开全部。点击问题标题进入详情，临时切换指标或基线，再展开「比较口径与来源」核对运行、数据集、采样步和预算。未完成或口径不一致时不计算相对基线差值。未登记的条件仍需人工核对。

搜索研究问题、实验名或 ID，也可以在「更多筛选」里按登记月份、类型、样本范围、关联血缘或档案内容缩小范围。未关联研究问题的实验在「未归类」分组中。

点击**实验名称**查看详情。点击「实验档案」列的「档案」打开报告或附件，也可直接访问[分类实验档案](http://127.0.0.1:8791/history/classification)。点击缩略图放大图片，点击文件名打开或下载原件。CSV 和混淆矩阵计数可以直接预览。

<a id="html"></a>
### 阅读 HTML 报告

将 UTF-8 编码的 `REPORT.html` 放在对应的 `studies/<实验ID>/` 下，图片和样式使用相对路径。已登记的实验同时存在 `REPORT.html` 和 `REPORT.md` 时优先打开 HTML，仍可切换到 Markdown。演示自带 Markdown 报告，自己的 HTML 无需套用模板。

默认可阅读正文、图片、表格和内联 SVG，使用目录定位章节或全屏阅读。报告自带的 JavaScript 默认关闭，仅对可信报告点击「启用脚本」并确认。切换文档后需重新授权。「下载 HTML」只保存原文件，分发时还需保留相对路径引用的资源。详见 [HTML 报告规范](HTML_REPORTS.md)、[报告模板](templates/REPORT.html) 和 [AI 生成提示词](#report-prompt)。

### 运行监控

左侧按实验分组，可在「全部」「运行中」「异常」之间切换，或选择具体状态。多次运行可展开选择，定位按钮可找回当前记录。右侧顶部显示运行 ID、数据集和已登记的执行信息。运行 ID 可复制，点击已关联的实验标题可返回详情。

运行摘要中的 Δ 表示与**上一次采样**的差值，百分比指标使用百分点（pp）。指标图表按内容高度排列，未采集或重复的项目可在「未展示的图表与指标」中核对原因。

| 操作 | 适合查看 | 使用方式 |
| --- | --- | --- |
| 曲线卡片「对比运行」 | 同一指标在不同运行中的变化过程 | 默认选中全部可比较的运行，可逐项勾选或切换「仅当前」「全选」。点击「退出对比」恢复单次视图。续训对比按本次运行步数对齐。 |
| 「全部曲线 · 纵轴全幅」与「全部曲线 · 纵轴局部」 | 查看完整范围或局部波动 | 切换纵轴后注意刻度变化。悬停、触摸或用左右方向键读数，Home / End 跳到首末点，Esc 收起。抽样图只能读取保留的点。 |

<a id="data"></a>
## 接入自己的实验

以下命令假定当前目录是仓库根目录，并已激活虚拟环境。也可以像上面的演示一样使用虚拟环境中 Python 的完整路径。

```sh
python validate.py --root results --studies studies
python server.py --root results --studies studies --port 8790
```

把 `results` 和 `studies` 替换为自己的目录。指定的目录必须存在。只有独立运行日志时可省略 `--studies`，直接在「运行监控」查看。所有运行都已放进实验目录时，可创建一个空的 `results` 作为 `--root`。启动后打开[本地实验总览](http://127.0.0.1:8790/)。

运行监控默认每 3 秒检查更新，可关闭「自动更新」。总览页每 4 秒检查活跃运行，每 12 秒检查实验目录更新。需要立即重新读取时，可点击总览右上角的「刷新」。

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
    REPORT.html                # 可选，交互式报告
    REPORT.md                  # 可选，Markdown 报告
    assets/                    # 本地图片、CSS 与脚本
    comparison.csv             # 可选，供整个实验的条形图使用
    runs/
      attempt-01/
        run.json               # 这里用文件中的 id 作为运行 ID
        train.jsonl
        val.jsonl
        status.json
```

### 一条可复现的接入示例

下面三个文件就能登记实验、运行和指标。每个运行 ID 应在整个观测台中唯一。未手写汇总时，实验详情和实验总览会从运行记录提取状态、指标、来源运行和评估步。完整字段、续训、状态枚举和汇总规则见[数据协议](PROTOCOL.md)。更多组合样例见 [demo.py](../demo.py)。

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

打开 [该运行](http://127.0.0.1:8790/runs/rank-cpu-01)。默认配置自动发现数值字段。下方 [YAML 配置示例](#yaml)会把最后一次验证显示为 **84.00%** 和 **12.4 ms**。

### 在本地项目维护研究问题和实验归属

实验之间的直接上游关系写在 `experiment.json` 的 `parents` 里。要让上例出现在「研究路线」和血缘图的研究问题筛选框中，可在 **`studies/research-route.json`** 登记问题。已有文件时将条目合并到 `questions` 数组，保留原有问题。

```json
{
  "questions": [
    {
      "id": "quality",
      "title": "怎样提高召回率？",
      "studies": ["rank-v1"],
      "metrics": ["validation.recall_10"]
    }
  ]
}
```

也可以在实验的 `experiment.json` 里写 `"question_ids": ["quality"]`，引用已登记的问题。两处声明会合并。同一实验可关联多个问题。默认基线、结论、下一步和报告引用分别写入问题的 `baseline`、`conclusion`、`next_plan` 和 `evidence`，详见[数据协议](PROTOCOL.md)。

### 读取与写入范围

- **训练与评估**。每条 JSONL 记录单独占一行，`step` 和指标用数字。既支持 `{"step":10,"loss":0.21}`，也支持上面的 `metrics` 嵌套格式。`status.json` 可保存 `status`、`validation`、`selected_step`、`test` 和 `test_step`。指定最终评估后，摘要可能对应较早的选中步数。测试记录用 `split: test` 或独立的 `test.json`。
- **读取范围**。训练历史超过 10,000 条有效记录时按固定步幅抽样，保留首末点并注明步幅。评估和遥测各读取最近最多 8 MB、5,000 行。目录索引按文件变化复用缓存，运行详情按需加载。
- **只读服务**。网页不提供新建、编辑、归类或隐藏记录的操作。服务拒绝 POST、PUT、PATCH、DELETE 请求，返回 HTTP 405。接入脚本、训练端记录器和报告生成工具由项目单独运行。
- **旧版兼容**。已有的 `studies/<实验ID>/observatory-edit.json` 仍可覆盖目的、要求、说明和父实验。已有的 `results/observatory-deleted-runs.json` 仍影响可见运行列表。服务不会创建或更新这两个文件。
- **Windows 增量同步**。适配器可用 `from recorder import atomic_json` 导入写入函数，再调用 `atomic_json(输出路径, 字典)`。它跳过内容未变化的 JSON，使用同目录临时文件和 `os.replace` 替换，遇到 `PermissionError` 会按 20、40、80、160 毫秒间隔重试。仍失败时保留原文件并抛出异常。

<a id="yaml"></a>
## 通过 YAML 自定义运行页

[分类、分割和检索模板](charts.example.yaml)可直接复制。先在独立文件里调整数据集名和字段，用 `python validate.py --root results --studies studies --charts docs/charts.example.yaml` 校验，再合并到服务实际使用的 `charts.yaml`。

编辑仓库根目录的 [charts.yaml](../charts.yaml)，保存后在运行页点击“刷新”。无需重新训练或重启服务。以下片段展示两个配置区的层次，合并到现有的同名映射里即可，避免重复定义顶层键。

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

- **摘要**用 `source` 选取 `validation`、`test`、`train`、`train_diag`、`telemetry`、`monitor`、`status`、`config` 或 `run`。`field` 可以是按优先级排列的候选字段列表。`precision` 指定小数位数，`show_step: true` 将可用的步数和轮次放进摘要数据。运行页将随机种子、进度移到顶部信息区，摘要卡只保留名称、数值和可用的变化量。`memory` 可用于显示显存。
- **单位**用 `fraction` 将 0–1 小数转为百分数，`percent` 表示值已是百分数，差值条形图可用 `pp` 表示百分点。摘要还可直接填写 `ms`、`GiB` 等单位。不要对 91.89 这样的百分数再次乘 100。
- **缺失值**。缺少有效数据时，先查看「未展示的图表与指标」。`hide_without_record: true` 在没有相应记录时隐藏摘要卡，`hide_if_missing: true` 在缺少具体值时隐藏。合法的零值仍会显示。YAML 语法错误时页面会提示，并尽可能沿用本次启动后的上一次有效配置。

### 图表类型

| `type` | 数据来源和用法 |
| --- | --- |
| `loss`、`validation` | 训练损失和验证指标，支持继承步数标记。验证图可用 `field` 指定指标。 |
| `line` | 多条曲线，`series` 中指定 `source`、`field`、`label` 和可选的 `split`。来源可选 `train`、`val`、`train_diag`、`telemetry`。 |
| `test` | 测试点和各场景条形图，多个测试步可显示曲线。读取 `test.json` 或已记录的测试评估。 |
| `bars` | 读取实验目录的 CSV，`labels` 中的列组合为标签，`field` 指定数值列。仅在 `--studies` 下的实验运行可用。 |
| `matrix` | 测试记录中的 `confusion_matrix` 或运行 JSON 中的 `matrix` 方阵，按真实行、预测列排列。也支持实验 CSV，用 `match` 选组，`category` 和 `pred_0` 等列从 0 编号。 |
| `image`、`class_iou` | 运行目录中的 PNG、JPEG 图片，或验证记录中的 `class_iou` 数组。 |

**验证和测试共用同一个字段时，请显式区分数据划分。** 例如 `val.jsonl` 同时记录了 `dev` 和 `test` 的 `accuracy`，可在 `type: line` 的卡片中分别定义两条曲线。把下面的划分名换成日志中的实际值。

```yaml
type: line
title: 准确率
unit: fraction
series:
  - {source: val, split: dev, field: accuracy, label: 开发集}
  - {source: val, split: test, field: accuracy, label: 测试集}
```

如果省略 `split`，单次运行的自定义曲线会读取同名字段的所有采样，开启「对比运行」时则会排除测试、训练和训练诊断采样。显式指定划分可让两种视图使用相同的数据。

`wide: true` 可让图表占据整行。`file` 只写对应目录中的文件名。跨运行对比请同时标明实验范围和比较条件，特别是不同种子、预算或中断步数。

<a id="ai"></a>
## 把部署、适配、升级和日常检查交给 AI

把下面任一段复制给能访问项目目录、终端和浏览器的编程助手。使用真实实验时，先把尖括号里的内容换成自己的路径或 ID。如果使用外部 AI 服务，先确认哪些日志可以提供给它。

### 1. 在我的电脑上部署并验收

```text
请在本机部署 https://github.com/Renalssance/experiment-observatory 。
如果已经有仓库，先检查工作区，保留我的改动。阅读 docs/GUIDE.md，在仓库内创建或复用
虚拟环境，安装 requirements.txt。Windows 先用 Get-Command 和 py -3.12 -V 核实真实解释器。
用 Get-NetTCPConnection（Windows）或 lsof / ss 检查端口 8791，空闲时启动 --demo，只监听本机。
如端口已占用，先检查 /api/health，复用同一个演示或选空闲端口，不要结束其他服务。
打开 /runs/classifier-tuned，核对 91.89%、0.210、两条曲线和混淆矩阵。
再打开 /runs/latency-batch，确认它标记为失败，末次采样是第 50 步、33.28 ms。
核对首页 3 项实验、6 次运行、2 个研究问题，确认 /api/health 的 demo 和 read_only 均为 true。
在 /lineage 按问题筛选并进入、退出路径追溯，在 /experiments/classification 点击运行 ID，
测试曲线对比、全选与单选、曲线中间步读数，再从 /roadmap 的实验档案列打开分类报告。
把实际访问链接、启动命令、停止方式和验收结果发给我。
```

### 2. 适配我的训练项目和数据集

```text
观测台目录是 <仓库路径>，实验日志位于 <结果目录>，数据集是 <数据集名>。
先读 docs/PROTOCOL.md。请只读抽查已完成、失败或中断、运行中各一条（如有），列出每个指标的文件、字段、
数据划分、单位、步数和选择检查点的依据。不要读取密钥、移动权重或重启训练。
先判断现有目录能否直接接入。格式不兼容时，在独立目录写可重复执行的转换脚本，
保留原始日志和运行 ID。不要把缺失值补成 0，也不要把验证集结果当成测试结果。
核对 experiment.json 的 parents、date、question_ids 和汇总口径，对照 research-route.json 检查问题归属。
沿用本地项目维护研究问题、实验和证据的方式。保持观测台只读，不增加网页写入功能。
核对 selected_step、test_step、class_iou 及 resume_from.run_id / step_mode。只同步变化文件。
按现有 charts.yaml 分别注册顶部摘要和下方图表，只修改这个数据集的配置。
先运行 validate.py，再用相同的 --root 和可选的 --studies 启动本机服务。
检查实验总览、血缘、实验详情、研究路线和档案，用浏览器对照原始日志核对首末点、
测试卡的显示条件和未展示原因。最后列出修改文件、访问链接和仍缺少的字段。
```

### 3. 查一次运行，比较两组结果

```text
打开 <观测台地址>，从 /lineage 找到 <实验ID> 的上游，比较 <运行A> 和 <运行B>。
先检查是否失败、中断或心跳超时，再核对数据划分、种子、预算、指标方向和检查点。
未完成运行的采样须单列。列出共同步数下的指标和各自末次
采样，分别注明运行状态和单位。准确率差用百分点，延迟差用毫秒。
从 /history/<实验ID> 核对报告与原始记录。给出简短结论、证据链接和不能比较的项。
只读检查，不修改实验文件或启动新任务。
```

### 4. 注册图表、接入记录器与排查异常

以下三个任务可单独复制。

```text
请参照 docs/charts.example.yaml，只为 <数据集> 配置 charts.yaml。核对有测试和无测试的
各一条运行，确认字段、split、单位、精度与缺失策略。若同一字段用于多个划分，
为每条自定义曲线显式指定 split，并比较单次视图和对比视图中的同一步读数。刷新运行页，验证顶部摘要、
多曲线同一步读数和「未展示的图表与指标」中的原因，切换到其他数据集确认没有残留卡片。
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
   保留本地研究问题映射、HTML 报告和相对资源路径。保持网页和服务只读，不恢复旧版写入接口。
   能从代码和样例判断的冲突直接解决。若两种解释会改变科研指标含义，先完成其他部分，
   列出冲突文件、两种口径和各自影响，向我确认后再处理该项。

4. 逐个暂存已解决的文件，确认 git ls-files -u 无输出，检查冲突标记并运行 git diff --cached --check。
   用独立虚拟环境安装新版依赖。
   运行 python -m unittest discover -v 和 node --test preview/test_preview.cjs。
   将原 --root 和可选的 --studies 转为绝对路径，传给 python validate.py 和新服务。重新转换时只写入新输出目录，
   并用新输出目录进行校验和对比。
   用 127.0.0.1 的空闲端口启动新版，先测演示，再用同一批项目样例对比新旧版。
   核对运行数量、指标原值与显示单位、曲线首末点、续训衔接和曲线对比。
   检查首页热力图、按研究问题筛选血缘、退出路径追溯、详情与档案列跳转、报告和附件。
   选一条已完成运行和一条中断或运行中的记录（如有），解释差异，修复回归后重测。

5. 验收通过后，在升级分支保存合并结果，给出版本号、冲突处理清单、迁移文件、
   新旧结果对照、新版目录和可直接执行的启动、切换与回退命令。若有未解决冲突或验收失败，
   保留旧版运行方式，明确列出阻塞项，不要覆盖旧目录或宣称升级成功。
```

<a id="report-prompt"></a>
### 6. 用已有实验结果生成交互式 HTML 报告

已有 HTML 可以直接放到实验目录。在「研究路线 → 实验档案」中阅读，支持切换 Markdown、展开目录、查看附件、图片放大与章节定位。需要从零生成时，将下面的提示词交给能读取实验项目的 AI，并替换尖括号中的内容。

```text
请为实验 <实验 ID 或实验目录> 生成一份可在实验观测台阅读的中文交互式 HTML 实验报告。
先阅读观测台的 docs/HTML_REPORTS.md 和 docs/templates/REPORT.html，结合项目实际结构执行。

1. 读取 experiment.json、已有报告、研究问题映射和各次运行的配置、状态、训练日志、
   验证及测试记录。核对数据来源、运行 ID、种子、数据集、划分、检查点和指标单位。
   只在目标实验目录生成 REPORT.html 及必要的 assets/ 资源。保留 Markdown 和原始数据。
   若已有人工维护的 REPORT.html，请另存为 REPORT-preview.html 并告知我。

2. 优先展示能回答研究问题的实际发现，再按需组织实验设计、结果对比、图件分析、
   局限性、下一步与复现信息。标出每个核心数字的来源和聚合口径。保留零值，
   区分训练、验证、测试及未完成的运行。不要编造缺失数据、结论或统计显著性。
   数据集、划分、预算或统计方式不一致时说明差异，避免计算误导性的提升幅度。

3. 使用 UTF-8 和自适应布局，沿用主页的深蓝标题、白底、浅灰蓝分隔线和蓝色交互。
   使用 h1～h3 组织章节，给标题和图片设置稳定的唯一 id，图片写明 alt。
   仅在核对数据来源时链接必要的运行或原始附件，避免重复导航。使用相对资源路径，
   不包含个人绝对路径、密钥或未经脱敏的日志。

4. 根据真实数据选择适合的交互，例如指标切换、曲线悬停读数、混淆矩阵和折叠参数。
   优先使用原生 HTML、CSS 和内联 SVG。若需要 ECharts 或 Plotly，使用本地脚本与
   内嵌数据，确保未启用脚本时仍能阅读关键结果。不要依赖外部 CDN 或联网请求。

5. 完成后在本地观测台打开报告，核对首末点、表格和汇总数字，测试目录定位、
   图片与附件、曲线交互、跨页面跳转和窄屏布局。报告实际生成路径、访问链接、
   未能验证的内容与原因。不要提交或推送到 GitHub。
```

<a id="troubleshooting"></a>
## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| Windows 没有生成虚拟环境 | 查看 `$LASTEXITCODE` 和 `Get-Command python`，用 `py -3.12` 或真实解释器路径重试。 |
| 启动失败或访问到旧服务 | 检查监听端口和 `/api/health` 中的 `demo`、`runtime_index`，必要时改用 `--port 0`。 |
| 首页没有预期的实验 | 检查实验 ID、目录和日期，清除热力图日期筛选。在「实验血缘」中选择「全部血缘」，也可以在研究路线中按问题查找实验。 |
| 问题下没有预期的实验 | 检查 `--studies`、问题 ID、实验目录名和 `studies` 或 `question_ids` 中的关联。清除筛选后，检查「未归类」分组。 |
| 报告能阅读但交互图表不工作 | 先确认报告来源可信，再启用脚本。检查资源是否使用相对路径，数据是否已嵌入，脚本是否依赖外部 CDN 或联网请求。 |
| 曲线对比没有数值 | 检查是否属于同一实验，是否登记数据集并配置了主要验证指标的摘要。核对字段、数据划分和单位。 |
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

指定 `--live-study latency` 可读取 `studies/latency/live.json`。新快照仅保存在内存中，服务重启后需重新读取。若快照位于远端，先在本机配置 SSH 别名和主机指纹。把密钥留在本机的 SSH 配置中。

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
| `experiments.py`、`research.py`、`inventory.py` | 实验与研究问题读取、归属解析和目录缓存 |
| `history.py`、`live.py` | 档案阅读与导出、实验快照读取 |
| `recorder.py`、`demo.py` | 训练端记录器和确定性演示数据 |
| `preview/`、`static/` | 总览、血缘、研究路线、报告阅读器与运行监控 |

```sh
python -m unittest discover -v
node --test preview/test_preview.cjs
```

修改 `build-icons.mjs` 的图标清单后，运行 `npm ci` 和 `npm run build` 重新构建本地 Kubai 图标。图标尺寸在 `preview/preview.css` 中设置。构建时会将 Kubai 动画引擎、图标动效和 `icon-motion.mjs` 的交互逻辑打包进 `static/app.js`，运行时无需联网。旧目录版用户请改用 `python server.py` 与 `from recorder import Recorder`，已有结果和实验目录仍可沿用。

</details>
