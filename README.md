# Experiment Observatory · 实验观测台

在浏览器里查看本地实验的血缘、运行状态、评估曲线与报告。服务使用 Python 标准库，默认只监听本机。仓库已包含前端资源和 Kubai 图标动效，克隆后即可启动演示。

## 快速启动

在仓库根目录执行（已验证 Python 3.12）：

```sh
python server.py --demo --port 8791
```

打开 [本机实验血缘页](http://127.0.0.1:8791/lineage)。演示会临时生成图像分类、文档检索和推理延迟三项实验，共六次运行，包含已完成和失败的样例。按 Ctrl+C 结束服务。

| 入口 | 用途 |
| --- | --- |
| `/lineage` 实验血缘 | 查看上下游实验，平移和缩放画布 |
| `/runs` 运行监控 | 查看单次运行和组合汇总、曲线、图件、配置与记录。隐藏运行后可撤销 |
| `/recent` 最近更新 | 按更新时间查看各研究问题最近有进展的实验 |
| `/roadmap` 研究路线 | 按研究问题浏览实验，按日期、血缘、样本范围或类型筛选 |
| `/history` 实验档案 | 阅读报告，打开图件、结果表和原始记录 |

## 浏览实验与定位运行

- **实验血缘**支持按登记日期或主线筛选。选择终点后会推荐一条较长的上游路径，也可指定起点、切换直接上游。浅色卡片表示相邻实验，省略号数字表示折叠的实验数。悬停可预览并打开实验，点击省略号进入分支，按 Esc 或后退恢复原视图。
- 拖动缩略图蓝框平移，点击缩略图定位。可输入 12% 至 250% 的缩放比例，回车确认，Esc 取消。适应全图时拖动会切换到可读大小。
- **实验详情**先展示主要结果和目的。血缘栏默认定位到当前实验，可横向查看上游。**研究路线**可按问题折叠和跳转，**最近更新**显示登记指标及结论。
- **运行监控**支持组合使用搜索和状态筛选。点击「定位当前」可清除筛选并回到当前运行。**实验档案**按日期分组，可搜索名称、ID 或日期。

服务在请求时检查实验目录，按文件时间、大小等信息复用未变化的元数据，同时到达的请求可共享目录扫描。缓存仅保存在当前进程内。运行列表仍按当前心跳时间判断超时，训练曲线在查看运行时读取。

## 接入真实实验

将运行日志放在已有的结果目录中。只看运行时可省略 `--studies`；需要血缘、研究问题或档案时，指定实验登记目录。

```sh
python server.py --root results --studies studies --port 8790
```

下面是一例目录结构。也可以将运行放在 `studies/<实验ID>/runs/<运行目录>/`，通过 `run.json` 的 `id` 登记唯一的运行 ID。

```text
results/
  latency-cpu/
    run.json
    val.jsonl
    status.json
studies/
  research-route.json
  latency/
    experiment.json
    REPORT.md
    metrics.csv
```

- 在 `results/<运行目录>/` 下，目录名就是运行 ID，`run.json` 可登记主机和配置。实验档案内的 `studies/<实验ID>/runs/<运行目录>/` 则以 `run.json` 登记的 ID 为准。`train.jsonl`、`val.jsonl` 每行写一个 JSON 对象，用数值型 `step` 表示步数。训练示例为 `{"step":10,"loss":0.21}`，评估示例为 `{"step":10,"split":"dev","metrics":{"p95_ms":12.4}}`。
- `status.json` 记录运行状态及可选的最终验证、测试结果。训练曲线完整显示不超过 10,000 条的有效记录。超过后按固定步幅抽样，保留首末点，页面标明步幅。评估和遥测各读取最近最多 8 MB、5000 行。
- `experiment.json` 示例为 `{"id":"latency","name":"延迟评估","parents":[]}`。把上游实验 ID 加入 `parents` 即可建立血缘。同目录的 `REPORT.md`、`SPEC.md`、CSV 与图件可从 `/history/latency` 浏览。
- `research-route.json` 示例为 `{"questions":[{"id":"speed","title":"并发如何影响延迟？","studies":["latency"]}]}`。完整的对比实验、多组运行、报告和实时快照示例见 [demo.py](demo.py)。

### 从训练程序写入心跳和遥测

从仓库根目录运行 Python，或将根目录加入训练程序的 Python 模块搜索路径。记录器会在输出目录维护 `monitor.json` 和 `telemetry.jsonl`。训练和评估曲线由实验程序写入各自的 JSONL 文件。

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

### 实时快照和档案导出

指定 `--live-study latency` 可读取 `studies/latency/live.json`。若快照在远端，可使用本机已配置的 SSH 别名和主机指纹：

```sh
python server.py --root results --studies studies --live-study latency --live-ssh lab-server /path/to/live.json
python history.py studies experiment-archive.zip
```

第二条命令可独立运行，将可发布的实验文档与附件导出为 ZIP。

## 开发与验证

| 路径 | 职责 |
| --- | --- |
| `server.py`、`runtime.py`、`store.py` | 本机 HTTP 服务、运行索引、日志与指标读取 |
| `experiments.py`、`inventory.py`、`history.py`、`live.py` | 实验登记、目录扫描与缓存、报告与附件、实时快照同步 |
| `recorder.py`、`demo.py` | 训练端记录器和演示数据 |
| `preview/`、`static/` | 页面外壳、研究视图、运行监控和交互样式 |
| `build-icons.mjs`、`icon-motion.mjs` | 构建本地 Kubai 图标及交互动效 |

修改图标或动效后，从仓库根目录重新构建。以下命令已使用 Node.js 24 和 npm 验证：

```sh
npm ci
npm run build
node --test preview/test_preview.cjs
python -m unittest -v test_monitor
```

已使用旧目录版的调用方，升级后请将启动入口改为 `python server.py`，训练端导入改为 `from recorder import Recorder`。已有实验文件可继续通过原来的 `--root`、`--studies` 路径读取。
