# Experiment Observatory · 实验观测台

把散落在运行目录里的日志、评估结果和报告放到同一个本地网页。沿着实验血缘找到一次改动，点进具体运行检查曲线，再回到报告核对结论。已有 JSON 或 JSONL 日志可以直接接入，无需重新训练。

[启动演示](#quickstart) · [交给 AI](#ai) · [页面导览](#pages) · [接入实验](#data) · [配置图表和摘要](#yaml) · [开发与验证](#dev)

![运行监控中展示验证准确率、训练损失、两组对比和混淆矩阵](docs/screenshots/run.png)

上图来自内置的**模拟数据**。两组分类模型都运行到第 100 步，验证准确率分别为 90.00% 和 91.89%。顶部摘要和曲线只看当前运行，标有“整个实验”的条形图对比两个方案。右下角矩阵按真实类别分行、预测类别分列。

<a id="quickstart"></a>
## 启动演示

准备 Git 和 Python，以下步骤用 Python 3.12 验证。前端资源已随仓库提供，运行服务只需安装 [requirements.txt](requirements.txt) 中的 PyYAML。

```sh
git clone https://github.com/Renalssance/experiment-observatory.git
cd experiment-observatory
python -m venv .venv
```

**Windows PowerShell**

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe server.py --demo --port 8791
```

**macOS / Linux** 如果系统只有 `python3`，创建虚拟环境时也请用 `python3`。

```sh
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py --demo --port 8791
```

打开 [分类运行页](http://127.0.0.1:8791/runs/classifier-tuned)，应看到验证准确率 **91.89%** 和训练损失 **0.210**。再打开 [延迟评估](http://127.0.0.1:8791/runs/latency-batch)，它在第 50 步中止，用来演示如何区分失败运行的最后一次采样和完成结果。

服务只监听 `127.0.0.1`。演示在临时目录生成三个实验、六次运行和一个组合汇总。按 Ctrl+C 正常退出后，演示目录会清理。若端口被占用，可更换 `--port` 并同步修改访问地址。

<a id="ai"></a>
## 把部署、适配和日常检查交给 AI

把下面任一段复制给能访问项目目录、终端和浏览器的编程助手。使用真实实验时，先把尖括号里的内容换成自己的路径或 ID。如果使用外部 AI 服务，先确认哪些日志可以提供给它。

### 1. 在我的电脑上部署并验收

```text
请在本机部署 https://github.com/Renalssance/experiment-observatory 。
如果已经有仓库，先检查工作区，保留我的改动。阅读 README，在仓库内创建或复用
虚拟环境，安装 requirements.txt。确认 8791 没有被占用后启动 --demo，只监听本机。
如端口已占用，先检查 /api/health，复用同一个演示或选空闲端口，不要结束其他服务。
打开 /runs/classifier-tuned，核对 91.89%、0.210、两条曲线和混淆矩阵。
再打开 /runs/latency-batch，确认它标记为失败，末次采样是第 50 步、33.28 ms。
把实际访问链接、启动命令、停止方式和验收结果发给我。
```

### 2. 适配我的训练项目和数据集

```text
观测台目录是 <仓库路径>，实验日志位于 <结果目录>，数据集是 <数据集名>。
请只读抽查一条已完成运行和一条未完成运行，列出每个指标的文件、字段、
数据划分、单位、步数和选择检查点的依据。不要读取密钥、移动权重或重启训练。
先判断现有目录能否直接接入。格式不兼容时，在独立目录写可重复执行的转换脚本，
保留原始日志和运行 ID。不要把缺失值补成 0，也不要把验证集结果当成测试结果。
按现有 charts.yaml 分别注册顶部摘要和下方图表，只修改这个数据集的配置。
用 --root 和需要的 --studies 启动本机服务，用浏览器对照原始日志核对首末点、
测试卡的显示条件和缺数据占位。最后列出修改文件、访问链接和仍缺少的字段。
```

### 3. 查一次运行，比较两组结果

```text
打开 <观测台地址>，从 /lineage 找到 <实验ID> 的上游，比较 <运行A> 和 <运行B>。
先核对数据划分、种子、预算、指标方向和检查点。列出共同步数下的指标和各自末次
采样，分别注明运行状态和单位。准确率差用百分点，延迟差用毫秒。
从 /history/<实验ID> 核对报告与原始记录。给出简短结论、证据链接和不能比较的项。
只读检查，不修改实验、隐藏运行或启动新任务。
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

下面三个文件就能登记实验、运行和指标。每个运行 ID 应在整个观测台中唯一。更多分组、报告、图件与组合汇总样例见 [demo.py](demo.py)。

**`studies/rank-v1/experiment.json`**

```json
{"id":"rank-v1","name":"检索基线","dataset":"my-search","parents":[],"purpose":"检查召回率和延迟"}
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

<a id="yaml"></a>
## 通过 YAML 自定义运行页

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
python -m unittest -v test_monitor
node --test preview/test_preview.cjs
```

修改 `build-icons.mjs` 或 `icon-motion.mjs` 后，运行 `npm ci` 和 `npm run build` 重新构建本地 Kubai 图标及动效。旧目录版用户请改用 `python server.py` 与 `from recorder import Recorder`，已有结果和实验目录仍可沿用。

</details>
