# 实验观测台数据协议

从[最小接入示例](GUIDE.md#data)开始，按需补充下列字段。文件使用 UTF-8，JSON 对象中的数值请写成数字。缺失值可省略，切勿补零。原生记录中 0、负数和小数均有效，不能使用 NaN 或 Infinity。

## 目录与标识

| 路径 | 用途与要求 |
| --- | --- |
| `results/<目录名>/` | 独立运行。目录名用于运行 URL。至少有 `run.json`、`status.json`、`monitor.json`、`train.jsonl`、`val.jsonl` 之一。 |
| `studies/<实验ID>/experiment.json` | 新建实验的登记文件。实验 ID 只能包含英文字母、数字、下划线、点和连字符，不能为单个点或两个点。 |
| `studies/<实验ID>/runs/<目录名>/run.json` | 实验下的运行。必须声明 `id`，也兼容 `run_id`。ID 规则同实验，可与目录名不同。 |
| `studies/research-route.json` | 可选的研究问题分组。未分组的实验仍可进入首页的近期实验列表。 |
| `studies/<实验ID>/REPORT.html`、`REPORT.md` | 可选的实验报告。优先显示 HTML，保留 Markdown、分析文档与附件。参见 [HTML 报告规范](HTML_REPORTS.md)。 |

运行 ID、独立运行目录名和组合汇总 ID 应全局唯一。独立运行建议使用与目录名相同的 `id`。服务启动时 `--root` 指向已有的 results 目录，只有实验目录时可传一个空目录。只有独立运行时省略 `--studies`。

### 接入前校验

```sh
python validate.py --root results --studies studies
python validate.py --root results --studies studies --charts docs/charts.example.yaml
```

命令只读检查运行 ID、所属实验、续训引用、受支持的元数据和日志行，核对数据集名称与实际匹配的 YAML 配置。它会顺序扫描日志全文件，大日志可能需要较长时间。正在写入的半行可能暂时报错，写完后可重新检查。返回码 0 表示无错误，1 表示记录或配置错误，2 表示命令参数或根目录有误。没有专用图表的提示不影响自动发现。校验无法判断研究设计是否可比，也无法替你确定单位和检查点选择。

## 实验登记

以下示例在 `studies/classify-v2/experiment.json` 声明一个实验。除明确给出的手工对比外，观测台不会把不同预算或种子的末次值自动求均值。

```json
{
  "id": "classify-v2",
  "name": "调低学习率",
  "dataset": "my-classification",
  "parents": ["classify-v1"],
  "purpose": "检查验证准确率是否提升",
  "change": "学习率从 0.1 降至 0.03",
  "date": "2026-12-01",
  "primary_metric": "accuracy"
}
```

| 字段 | 含义及缺省行为 |
| --- | --- |
| `id`、`name`、`dataset` | ID 默认取目录名，显式填写必须一致。名称默认取 ID。数据集供下属运行的图表匹配使用。 |
| `parents`、`question_ids` | 直接上游实验 ID 和研究问题 ID 数组，默认空。旧的单上游 `parent` 也可读取。避免循环引用。 |
| `purpose`、`requirement`、`description`、`change`、`changes` | 实验目的、要求、说明、关键改动、逐项改动。最后一项可为字符串数组或四列数组，按改动项、原值、新值、原因排列。 |
| `kind`、`scope`、`place`、`date` | 类型、样本范围字符串数组、运行位置、上海时区的日期 `YYYY-MM-DD`。未登记日期的实验可在“全部血缘”查看。 |
| `status`、`completed` | 状态字符串和完成标记。完成可填日期字符串或 true。实验目录的 `status.json` 中 `phase` 或 `status` 优先。 |
| `primary_metric`、`primary_run` | 主指标字段名、可选的独立运行目录名。后者用于详情页单次运行曲线和评估。 |
| `metric`、`metric_label`、`metric_source` | 手工主结果、带单位的显示名称、来源对象。来源可含 `group`、`state`、`step`。手工结果按显示口径填写，例如标签含 % 时填 91.89。 |
| `comparison`、`groups`、`budgets`、`delta_unit` | 可选的逐组对比序列、组名映射、预算数组、差值单位。按下面示例成套填写。 |
| `conclusion`、`delta`、`report`、`csv` | 可选结论、差值文字、报告文件名、指标表文件名。默认优先发现 `REPORT.md` 等报告。 |

**自动汇总**  未登记实验状态时，优先展示运行中，再按各运行的一致状态展示，混合终态标为“状态不一”。未提供手写主结果、对比或独立主运行时，先查验证标量，仅无可用验证结果时查测试标量。优先按运行记录时间，再按文件更新时间选择有值的运行，标明来源 ID、状态和评估步。主指标默认取首个可用标量，建议显式指定 `primary_metric`。API 返回原值，页面可沿用 YAML 摘要中的单位和精度。实验状态自动推断时，时间优先取运行记录时间，其次取登记日期，最后参考档案文件时间。未完成运行的采样不能当作完成结论。

**手工对比**  可把以下字段合并到登记文件。每个点按 `[评估步, 主指标显示值, 训练损失或 null]` 排列。种子和预算用数字，组 ID 使用字母、数字、下划线或连字符，组名放在 `groups`。填写真实预算，按步数升序排列，不要补齐未运行的步。

```json
{
  "completed": "2026-12-01",
  "metric": 91.89,
  "metric_label": "验证准确率 (%)",
  "metric_source": {"group":"调低学习率","state":"COMPLETED","step":100},
  "groups": {"base":"基线","tuned":"调低学习率"},
  "budgets": [100],
  "delta_unit": "百分点",
  "comparison": [
    {"group":"base","seed":42,"budget":100,"state":"COMPLETED","points":[[50,86.4,0.49],[100,90.00,0.28]]},
    {"group":"tuned","seed":42,"budget":100,"state":"COMPLETED","points":[[50,87.9,0.43],[100,91.89,0.21]]}
  ]
}
```

**分组**  在 `studies/research-route.json` 中登记问题。首页的研究进展按每个问题取最近一项实验，再展示最近有更新的三个问题。近期实验排除正在运行的实验，按更新时间倒序分页。实验日期热力图按 `date` 统计，点选日期可分页查看当天的全部实验。研究路线包含完整列表和未归类实验。

```json
{"questions":[{"id":"quality","title":"哪种方案提高了准确率？","studies":["classify-v1","classify-v2"]}]}
```

问题可以额外填写 `status`、`baseline`（已关联实验的 ID）、`metrics`（按优先级排列，如 `["validation.accuracy","test.accuracy"]`）、`conclusion`、`next_plan` 和 `evidence`。例如 `[{"study":"classify-v1","file":"REPORT.md"},{"study":"classify-v2","file":""}]` 分别关联报告和实验详情。文件须在对应档案中可见。结论由研究人员填写。

研究问题及实验归属由本地项目维护。观测台读取 `research-route.json` 中问题的 `studies`，并合并各实验 `experiment.json` 中的 `question_ids`。`exclude_studies` 仅排除从实验声明继承的关联。页面中的临时比较和筛选不会更新文件。

问题详情按实验、数据划分和指标字段各取最近一次有值运行的登记采样。查看 `observations` 可核对来源、步数、数据集和单位。只有两边实验和运行均已完成，数据集、字段、划分、单位、步数及登记的样本、预算和统计方式一致时才计算差值。未登记的条件仍需人工核对。百分比之间的差值按百分点（pp）显示。

## 运行、评估与心跳

**run.json**  最小登记只需 ID。可选字段包括 `experiment_id`（须匹配父实验）、`name`、`dataset`、`group` 或 `method`、`seed`、`host`、`status`、`config`、`resume_from`。历史项目可直接登记 `validation`、`test` 指标对象和 `evaluation_step`、`test_step`。详情中的手工登记字段优先，保留合法零值。

```json
{"id":"tuned-s42","experiment_id":"classify-v2","dataset":"my-classification","group":"tuned","seed":42,"host":"gpu-1","config":{"steps":100,"lr":0.03}}
```

**train.jsonl 与 val.jsonl**  每行一个 JSON 对象，`step` 为数值，支持顶层或嵌套在 `metrics` 内的指标。以下第一行为训练样例，后两行为验证和测试样例，写入各自文件。

```jsonl
{"step":100,"loss":0.21,"accuracy":0.93}
{"step":100,"split":"val","metrics":{"accuracy":0.9189}}
{"step":80,"split":"test","metrics":{"accuracy":0.90}}
```

验证划分可用 `val`、`valid`、`validation`、`dev`、`development` 或省略。独立测试用 `test`。固定训练诊断可放在 `train_diag.jsonl`，也可用 `split: train_diag`。训练日志超过 10,000 条有效记录时按固定步幅抽样，保留首末点。其余序列读取最近 8 MB 内至多 5,000 行，跳过损坏记录并在运行详情提示。

**status.json**  记录终态或运行快照。进度 `step` 可以晚于验证选中步 `selected_step`，测试步单独写 `test_step`。可另写 `selected_epoch`、`time`（Unix 秒）、`error`、`error_type`、`note`。兼容 `best_step`、`best_epoch`、`full_time_validation`。没有评估摘要时取对应划分的选中步或末条有效记录。

```json
{"status":"COMPLETED","step":100,"selected_step":100,"validation":{"accuracy":0.9189},"test_step":80,"test":{"accuracy":0.90}}
```

**每类 IoU**  分割任务将每类比例按类别顺序写入验证记录。若另有 `status.json`，建议明确写入 `selected_step`。同一步日志补齐摘要缺少的字段，同名字段以摘要为准。步数未知时会尝试按唯一匹配的指标或轮次定位，无法定位时不会借用其他步或测试划分的数组。

```jsonl
{"step":4000,"split":"val","metrics":{"miou":0.85,"pixel_accuracy":0.95,"class_iou":[0.79,0.84,0.92]}}
```

```json
{"status":"COMPLETED","step":4000,"selected_step":4000,"validation":{"miou":0.85,"pixel_accuracy":0.95}}
```

**test.json**  也可以单独保存一次测试，记录 `split`、`step`、`metrics`、可选的 `confusion_matrix` 和 `scenarios`。矩阵必须是非负方阵，行对应真实类别，列对应预测类别。只提供矩阵时保留同一步已选测试分数。请保证多处登记的同一步分数一致。

```json
{"split":"test","step":80,"metrics":{"accuracy":0.90},"confusion_matrix":[[45,5],[5,45]]}
```

**状态**  运行状态优先读取 `monitor.json.status`，其次读取 `status.json.status` 和 `run.json` 的状态。请在训练的成功和异常退出路径都关闭 [Recorder](../recorder.py)。它默认每 10 秒写入 `monitor.json`，调用 `update` 时追加 `telemetry.jsonl`。时间戳使用 Unix 秒。运行页每 3 秒轮询一次，血缘页每 4 秒同步可见活跃任务。

| 状态 | 页面含义 |
| --- | --- |
| `RUNNING` | 运行中，需提供最近 120 秒内的 `heartbeat`。 |
| `STALE`、`UNCONFIRMED` | 声明运行中但心跳超时、缺失或状态未知。 |
| `COMPLETED`、`PASS` | 已完成、检查通过。 |
| `FAILED`、`INTERRUPTED`、`TIME_LIMIT` | 失败、已中断、达到时间上限。建议同时写入原因。 |
| `STOPPED`、`CANCELLED`、`CANCELED` | 已停止、已取消。 |
| `PENDING`、`QUEUED`、`WAITING_GPU` | 等待中、排队中、等待 GPU。 |
| `TRAIN`、`EVALUATE`、`TEST` | 组合实验的训练、评估和测试阶段。 |

## 续训

将以下对象合并到子运行的 `run.json`。上游可在另一个实验内。通过运行 ID 查找并链接上游，不读取权重文件。继承曲线只保留至检查点，原始日志和进度不会被改写。

```json
{"resume_from":{"run_id":"base-s42","step":10,"checkpoint":"ckpt_step10.pt","step_mode":"absolute"}}
```

| 字段 | 约定 |
| --- | --- |
| `run_id` | 必填的上游运行 ID。兼容已有的 `run` 键。 |
| `step` | 正整数，继承的检查点步数。 |
| `checkpoint` | 可选的显示名称。 |
| `step_mode` | `absolute` 保留 11、12 等全局步数。`relative` 将 1、2 等本次步数加 10。 |

省略模式时先看训练日志，再看评估日志。如果第一条有效步大于继承步则按绝对步处理，否则按相对步处理。稀疏记录或从检查点同一步重新记录时务必明确填写。默认损失与验证图显示累计步数，自定义 `line` 读取原始记录步数。

## 图表与附件

[三个完整模板](charts.example.yaml)覆盖分类、语义分割和检索。摘要的 `fraction` 会乘 100，`percent` 直接显示百分数，`precision` 默认为 2。自定义曲线可在 `note` 标明 ms 等单位。摘要单位为 B 的较大数值按十进制缩写，悬停仍可查看原始字节数。未注册自动发现的普通数值保持原始口径。

实验级柱图读取实验目录下的 CSV。例如下表配合 `{type: bars, title: 末次验证准确率, file: comparison.csv, labels: [method, step], field: value, unit: percent}`。它与 `experiment.json` 的逐步对比序列分别配置。

```csv
method,step,value
基线,100,90.00
调低学习率,100,91.89
```

档案页可预览 1 MB 以内的 CSV，最多 50 行数据、24 列，每个单元格最多展示 256 个字符。下载保留原文件名与内容。与 `*_confusion.png` 同目录、同名的 CSV 可作为计数表紧邻图片展示。观测台仅展示数据。旧版的 `observatory-edit.json` 和 `results/observatory-deleted-runs.json` 仍可读取，服务不会创建或修改这些文件。
