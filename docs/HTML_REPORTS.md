# HTML 实验报告约定 v1

将 [推荐模板](templates/REPORT.html) 复制到一个已登记的实验目录，替换双花括号字段并删除不适用的部分。已有 HTML 可直接接入，无需套用模板。

## 文件与入口

```text
studies/
  classify-v1/
    experiment.json
    REPORT.html
    REPORT.md
    assets/
      validation.png
      report.css
      chart.js
    runs/
      seed-0/
        run.json
        val.jsonl
```

- 实验根目录优先使用 `REPORT.html`、`REPORT.htm`、`index.html` 或 `index.htm`，再回退到 `REPORT.md` 等文档。`ANALYSIS.html`、`COMPARISON.html`、`ABLATION.html` 及其他 HTML 文件也可作为文档切换。
- 支持 UTF-8 的完整 HTML 和正文片段。`title` 用作报告名称，建议注明实验名。`eo-study`、`eo-question`、`eo-report-version` 是生成工具可选的元数据。实际实验归属由目录决定，研究问题关系以本地项目的声明为准。
- 图片、样式、经典 JavaScript 脚本使用相对路径。推荐发布在报告同级的 `assets/` 内，也可用 `images/`、`figures/`、`css/`、`js/` 和 `*_files/`。只发布必要文件。不要将密钥、个人信息或未脱敏日志放入这些目录。
- 同级报告与附件可写成 `<a href="ANALYSIS.html#errors">误差分析</a>` 和 `<a href="results.csv">结果表</a>`。运行目录中已收录的图片可以直接用 `<img id="cm-seed-0" src="runs/seed-0/confusion_matrix.png" alt="种子 0 混淆矩阵">`。
- “下载 HTML”保存原始单文件，不会自动打包外部资源。如果需要独立分发，可用内嵌样式、SVG 和数据图片生成自包含报告，或用 `python history.py studies experiment-archive.zip` 导出档案并保留相对路径。分享前检查归档内容。

## 阅读与引用

报告目录根据 `h1` 到 `h3` 生成。给重要标题、章节和图片分配唯一且稳定的 `id`，为图片提供有意义的 `alt`。缺少 ID 时阅读器会补临时编号，调整报告结构后这些编号可能改变。

- 页内定位使用 `<a href="#results">逐次结果</a>`。
- 从观测台访问指定章节可使用 `/history/classify-v1?doc=REPORT.html&section=results`。生成 HTML 时应转义 URL 中的 & 符号。
- 实验和运行分别链接到 `/experiments/classify-v1` 和 `/runs/seed-0`，问题与血缘分别用 `/questions/Q1` 和 `/lineage?question=Q1`。替换为已登记的真实 ID，并对动态路径段和查询参数做 URL 编码。
- 如需在问题详情中引用报告，请在本地项目的 `research-route.json` 里维护 `evidence`。每项包含 `study`、`file`，可用 `anchor` 指定章节或图件的 ID，用 `label` 指定名称。观测台读取这些引用并定位到对应内容。
- 目录和列表可折叠。全屏阅读可按 Esc 退出。同一个标签页在当前会话内按实验和文档记住滚动位置，带章节的链接优先定位到目标。

## 图表、安全与兼容范围

默认阅读模式支持内联或本地 CSS、表格、图片、行内 SVG、折叠和锚点。优先让核心结果无需 JavaScript 即可阅读。建议将训练曲线的横轴标明为步数或轮次，验证与测试分开显示，注明采样位置和聚合口径，保留合法零值。

本地脚本只在点击“启用脚本”并确认信任后执行，切换文档或关闭脚本即结束本次授权。可用本地 ECharts 或 Plotly 经典脚本包，将图表数据直接写入报告。用脚本块注册事件，避免内联事件属性。示例结构如下。

```html
<div id="curve" style="width:100%;height:320px"></div>
<script src="assets/echarts.min.js"></script>
<script>
  const chart = echarts.init(document.getElementById('curve'));
  // 由生成程序注入已核验的横轴与观测值。
  chart.setOption({ xAxis: { type: 'value' }, yAxis: { type: 'value' },
                    series: [{ type: 'line', data: [] }] });
  new ResizeObserver(() => chart.resize()).observe(document.getElementById('curve'));
</script>
```

报告在独立沙箱内运行。阅读器限制脚本、资源加载、表单和页面导航，不提供直接访问观测台 DOM、存储或写入接口的权限。远程 CDN、联网请求、嵌套网页、动态模块加载、要求同源存储或动态求值的组件不在兼容范围内。仅对来源可信的报告开启脚本。直接在浏览器中打开下载的原始 HTML 时，观测台不会提供上述隔离。
