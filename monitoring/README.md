# 接入实验观测台

在仓库根目录执行以下命令。将 results 换为已有运行目录。可选的 --studies 指向实验档案的父目录。

```sh
python -m monitoring.server --root results --studies studies --port 8790
```

打开 http://127.0.0.1:8790/runs 。每个运行放在 results 下的独立目录中，目录名是运行 ID。服务每次读取本地文件，页面每 5 秒刷新。可将其他机器的记录同步到这两个目录。

| 文件 | 用途 |
| --- | --- |
| run.json | 可选的运行登记，可含 host、status、config |
| monitor.json、telemetry.jsonl | Recorder 自动维护的状态、心跳与采样 |
| train.jsonl、val.jsonl | 每行一个 JSON 对象，以 step 为数值横轴。写入任意数值字段，或放入 metrics 对象，split 区分评估集 |
| status.json | 运行状态，可含 validation、test 两个最终评估对象 |
| PNG、JPEG | 在运行详情中访问图件 |

分类训练可在 train.jsonl 中写入 `{"step":10,"loss":0.21}`，在 val.jsonl 中写入 `{"step":10,"split":"dev","accuracy":0.94}`。性能测量只需在 val.jsonl 写入 `{"step":1,"metrics":{"p95_ms":12.4,"requests_per_second":160}}`。数值按日志原单位展示。训练曲线按完整历史抽样并保留首末点，页面提示步幅。评估和遥测最多读取最近 8 MB、5000 行。

```python
from monitoring.recorder import Recorder

recorder = Recorder("results/latency-cpu", {"device": "cpu"})
try:
    recorder.update(step=1, phase="benchmark", latency_ms=12.4)
except BaseException:
    recorder.close("FAILED")
    raise
else:
    recorder.close("COMPLETED")
```

可选档案采用 studies/<实验ID>/experiment.json，内容如 `{"id":"bench","name":"延迟评估","parents":[]}`。同目录的 REPORT.md、SPEC.md、CSV 与图件会出现在 /history/bench。可将运行放在该实验的 runs/<目录>/ 下，使用 run.json 的 id 关联日志。运行 ID 应跨实验唯一。/lineage 显示登记的上游，/experiments/bench 展示该实验的运行。

运行 `python -m unittest monitoring.test_monitor` 验证接入。

## 模拟预览

在仓库根目录运行 `python -m monitoring.server --demo --port 8791`，打开 http://127.0.0.1:8791/runs 。模拟模式为图像分类、文档检索和推理延迟生成三组实验、六次运行与配套报告。每次启动都会创建独立的临时数据目录，页面顶部显示“模拟数据”。

入口包括 /lineage、/runs、/recent、/roadmap、/history。
研究问题与实验的映射可写入档案根目录的 research-route.json。运行监控中的删除仅隐藏运行，可撤销。
模拟模式从本地快照演示分组进度、同步时间与曲线。实际部署可指定 --live-study 实验ID 读取该实验的 live.json，或同时指定 --live-ssh SSH别名 远端快照路径。快照格式见 demo.py。SSH 使用本机配置和已登记的主机指纹。
