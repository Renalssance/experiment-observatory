"""Build a deterministic preview in a fresh, disposable directory."""
import json
import math
import struct
import zlib
from pathlib import Path


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def confusion_image(path, accuracy):
    """Illustrate a balanced binary confusion matrix using synthetic counts."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    pixels = bytearray()
    for y in range(128):
        pixels.append(0)
        for x in range(128):
            fraction = accuracy if (x < 64) == (y < 64) else 1 - accuracy
            pixels.extend((int(238-210*fraction), int(247-125*fraction), int(250-116*fraction)))
    header = struct.pack(">2I5B", 128, 128, 8, 2, 0, 0, 0)
    path.write_bytes(bytes.fromhex("89504e470d0a1a0a") + chunk(b"IHDR", header)
                     + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


def populate(root: Path):
    results = root / "results"
    studies = root / "studies"
    results.mkdir()
    plans = [
        ("classification", "图像分类", "比较两种学习率下的验证集准确率。", [], "验证准确率 (%)", 68, 94,
         [("classifier-baseline", "基线学习率"), ("classifier-tuned", "调低学习率")]),
        ("retrieval", "文档检索", "比较两种检索策略在固定查询集上的召回率。", [], "Recall@10 (%)", 52, 87,
         [("retrieval-sparse", "稀疏检索"), ("retrieval-hybrid", "混合检索")]),
        ("latency", "推理延迟", "测量分类模型在不同并发条件下的第 95 百分位响应时间。", ["classification"], "P95 延迟 (ms)", 54, 27,
         [("latency-single", "单请求推理"), ("latency-batch", "批量推理")]),
    ]
    studies.mkdir()
    dump(studies / "research-route.json", {"questions": [
        {"id":"quality","title":"哪种方案能提高任务质量？","studies":["classification","retrieval"]},
        {"id":"speed","title":"并发如何影响响应时间？","studies":["latency"]}]})
    for key, name, purpose, parents, metric, start, end, variants in plans:
        study = studies / key
        study.mkdir(parents=True)
        dump(study / "experiment.json", dict(id=key, name=name, parents=parents, purpose=purpose, kind="对比", scope=["子集"], date="2026-11-27", completed="2026-11-27", place="模拟主机", change=f"对照方案：{variants[0][1]}、{variants[1][1]}"))
        report = [f"# {name}实验报告", "本档案使用确定性生成的模拟数据。", purpose,
                  "| 运行 | 最后采样步 | " + metric + " |", "| --- | --- | --- |"]
        comparisons = []
        for index, (run_id, variant) in enumerate(variants):
            run = study / "runs" / run_id
            run.mkdir(parents=True)
            stopped = run_id == "latency-batch"
            state = "FAILED" if stopped else "COMPLETED"
            dump(run / "run.json", dict(id=run_id, dataset="demo-"+key, group=variant, seed=42, host="demo-cpu" if key == "retrieval" else "demo-gpu",
                                         config={"方案": variant, "数据来源": "模拟数据"}))
            rows = []
            for step in range(0, 55 if stopped else 101, 5):
                progress = (1 - math.exp(-step / 34)) * (0.92 + index * 0.08)
                value = round(start + (end-start)*progress + math.sin(step/6+index)*0.8, 2)
                rows.append(dict(step=step, metrics={metric: value}))
            (run / "val.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
            comparisons.append(dict(group=run_id, seed=42, budget=100, state=state, host="模拟主机", points=[[r["step"], r["metrics"][metric], None] for r in rows]))
            if key == "classification":
                confusion_image(run/'validation_confusion.png', value/100)
                # Two classes of 5,000 synthetic samples, matching the final percentage.
                correct = round(value * 100)
                a, b = correct // 2, correct - correct // 2
                dump(run/'validation_matrix.json', {"matrix": [[a, 5000-a], [5000-b, b]]})
                (run/'validation_confusion.csv').write_text(
                    f"真实类别 / 预测类别,0,1\n0,{a},{5000-a}\n1,{5000-b},{b}\n", encoding='utf-8')
                losses = [dict(step=i, loss=round(1.4*math.exp(-i/38)+0.13+0.04*math.sin(i), 3)) for i in range(101)]
                (run / "train.jsonl").write_text("".join(json.dumps(row)+"\n" for row in losses), encoding="utf-8")
            receipt = dict(status=state, step=rows[-1]["step"], selected_step=rows[-1]["step"], validation=rows[-1]["metrics"])
            if stopped:
                receipt['error'] = '模拟批量推理超时，第 50 步后中止。以下数值为最后一次成功采样。'
            dump(run / "status.json", receipt)
            dump(run / "monitor.json", dict(status=state, phase="failed" if stopped else "finished",
                                             step=rows[-1]["step"]))
            metadata = json.loads((run/"run.json").read_text(encoding="utf-8"))
            dump(run/"run.json", {**metadata, "validation": rows[-1]["metrics"], "evaluation_step": rows[-1]["step"]})
            report.append(f"| {variant} | {rows[-1]['step']} | {value:.2f} |")
        manifest = json.loads((study/"experiment.json").read_text(encoding="utf-8"))
        reference = comparisons[-1]  # Preserve the declared summary of the last variant.
        step, measured, _ = reference["points"][-1]
        manifest["metric_source"] = dict(group=dict(variants)[reference["group"]], state=reference["state"], step=step)
        manifest["delta_unit"] = "ms" if key == "latency" else "百分点"
        manifest.update(comparison=comparisons, budgets=[100], metric_label=metric, metric=str(measured), groups=dict(variants), csv="metrics.csv")
        dump(study/"experiment.json", manifest)
        study.joinpath("comparison.csv").write_text("method,step,value\n" + "".join(
            f"{dict(variants)[c['group']]},{c['points'][-1][0]},{c['points'][-1][1]}\n"
            for c in comparisons), encoding="utf-8")
        study.joinpath("metrics.csv").write_text("run,step,value\n" + "".join(
            f"{c['group']},{step},{value}\n" for c in comparisons for step,value,_ in c['points']), encoding="utf-8")
        if key == "latency":
            report.append("批量推理的模拟运行在第 50 步中止，表中保留最后一次成功采样。")
        (study / "REPORT.md").write_text("\n".join(report), encoding="utf-8")
    curves = {}
    for run in (studies/'classification'/'runs').iterdir():
        rows = [json.loads(line) for line in (run/'val.jsonl').read_text().splitlines()]
        losses = [json.loads(line) for line in (run/'train.jsonl').read_text().splitlines()]
        curves[run.name] = [dict(epoch=i+1, train_loss=losses[row['step']]['loss'],
                                 val_miou=next(iter(row['metrics'].values()))/100)
                            for i,row in enumerate(rows[1:])]
    dump(studies/'classification'/'live.json', dict(status=dict(phase="COMPLETED"),
         running=False, curves=curves, steps_per_epoch=5, epochs=20, seed=42,
         labels=dict(plans[0][-1]), validation_label="验证准确率", train_label="训练损失"))
    return results, studies


if __name__ == '__main__':
    import sys
    from tempfile import TemporaryDirectory

    if sys.argv[1:] == ['--own-directory']:
        with TemporaryDirectory(prefix='experiment-demo-') as folder:
            print(folder, flush=True)
            sys.stdin.buffer.read(1)
