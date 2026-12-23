'use strict';

const campaignView = (() => {
  const int = new Intl.NumberFormat('zh-CN');
  const score = value => `${value.toFixed(2)}%`;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const liveGroups = {uniform: {label: '均匀选点', color: 'var(--sage)'}, no_ib: {label: '学习无 IB', color: 'var(--steel)'}, full_ib: {label: '完整 IB', color: 'var(--accent)'}};
  const liveClock = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const plannedEpochs = snapshot => Number.isInteger(snapshot.epochs) && snapshot.epochs > 0 ? snapshot.epochs : null;

  const syncErrors = {timeout: 'SSH 同步超时', invalid_snapshot: '服务器快照格式无效',
    ssh_unavailable: 'SSH 暂时无法连接', api_unavailable: '本机运行接口暂时无法读取'};

  function plot(series, {small = false, join, percent = false, name, palette, control, showPoints = false}) {
    const w = small ? 173 : 506;
    const h = small ? 106 : 233;
    const left = small ? 30 : 44;
    const top = small ? 9 : 21;
    const right = w - (small ? 10 : 28);
    const bottom = h - (small ? 19 : 33);
    const values = series.flatMap(item => item.points);
    if (!values.length) return '<p class="muted">暂无有效曲线记录</p>';
    const maxStep = values.reduce((n,p)=>Math.max(n,p[0]),1);
    const min = values.reduce((n,p)=>Math.min(n,p[1]),Infinity);
    const max = values.reduce((n,p)=>Math.max(n,p[1]),-Infinity);
    const span = Math.max(max - min, .001);
    const low = min < 0 ? min - span * .1 : Math.max(0, min - span * .1);
    const high = max + span * .13;
    const x = step => left + step / maxStep * (right - left);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    const count = small ? 2 : 4;
    const label = value => value >= 1000 ? `${+(value / 1000).toFixed(1)}k` : `${Math.round(value)}`;
    const ticks = Array.from({length: count + 1}, (_, i) => {
      const row = top + (bottom - top) * i / count;
      const value = high - (high - low) * i / count;
      return `<path d="M${left} ${row}H${right}" stroke="var(--line)"/><text x="${left - 5}" y="${row + 3}" text-anchor="end">${value.toFixed(percent ? 0 : 2)}</text>`;
    }).join('');
    const ticksX = Array.from({length: count + 1}, (_, i) => `<text x="${x(maxStep * i / count)}" y="${bottom + 15}" text-anchor="middle">${label(maxStep * i / count)}</text>`).join('');
    const separator = join ? `<path d="M${x(join)} ${top}V${bottom}" stroke="var(--accent)" stroke-opacity=".62" stroke-dasharray="4 3"/>${small ? '' : `<text class="join-label" x="${x(join) + 5}" y="${top - 5}">${join} 步</text>`}` : '';
    const graph = series.map(({group, points}) => {
      const color = palette[group].color;
      const pointsText = points.map(([step, value]) => `${x(step).toFixed(2)},${y(value).toFixed(2)}`).join(' ');
      const focus = group === control;
      const counts = small ? '' : points.filter((p, i) => p[2] && p[2] < 3 && p[2] !== points[i - 1]?.[2]).map(([step, value, n]) => `<circle cx="${x(step)}" cy="${y(value)}" r="2.7" fill="${color}"><title>${int.format(step)} 步 · ${n} 个种子</title></circle><text x="${x(step) + 4}" y="${y(value) + (group === 'no_ib' ? 13 : -6)}" class="series-label" data-group="${group}">n=${n}</text>`).join('');
      const markers = showPoints ? points.map(([step, value]) => `<circle cx="${x(step)}" cy="${y(value)}" r="2.5" fill="${color}"><title>${palette[group].label} · ${int.format(step)} 步 · ${percent ? score(value) : value.toFixed(4)}</title></circle>`).join('') : '';
      return `<polyline class="graph-line" data-group="${group}" points="${pointsText}" stroke="${color}" stroke-width="${focus ? 2.5 : 1.5}"></polyline>${counts}${markers}`;
    }).join('');
    return `<svg class="plot" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escape(name)}">${ticks}${ticksX}${separator}${graph}${small ? '' : `<text x="${right}" y="${h - 4}" text-anchor="end">累计步数</text>`}</svg>`;
  }

  function liveState({connected, running, status = {}}, archivedCompleted = false) {
    if (status.phase === 'COMPLETED' || (!status.phase && archivedCompleted)) return '已完成';
    if (status.phase === 'FAILED') return '失败';
    if (!connected) return '等待同步';
    if (!running) return '状态待确认';
    return {WAITING_GPU: '等待 GPU', TRAIN: '训练中', EVALUATE: '评估中', TEST: '测试中'}[status.phase] || '运行中';
  }

  function livePhase(status, snapshot) {
    const epochsPerGroup = plannedEpochs(snapshot);
    const name = escape(status.arm);
    if (!name || !status.epoch) return '';
    const detail = status.phase === 'EVALUATE' ? ` · ${status.split === 'val' ? '验证集' : '训练集'}评估`
      : status.batch ? ` · 第 ${status.batch}${snapshot.steps_per_epoch ? ` / ${snapshot.steps_per_epoch}` : ''} 批` : '';
    return `${name} · 第 ${status.epoch}${epochsPerGroup ? ` / ${epochsPerGroup}` : ''} 轮${detail}`;
  }

  function liveDetails(snapshot, archivedCompleted) {
    const {status = {}, curves = {}, synced_at: syncedAt, connected} = snapshot;
    const stepsPerEpoch = snapshot.steps_per_epoch || 1;
    const epochsPerGroup = plannedEpochs(snapshot);
    const groupSteps = stepsPerEpoch * epochsPerGroup;
    const palette = Object.fromEntries(Object.keys(curves).map((key,i)=>[key,{
      label:escape(snapshot.labels?.[key] || key), color:['var(--accent)','var(--steel)','var(--sage)'][i%3]}]));
    const records = Object.entries(palette).map(([group, {label}]) => {
      const points = curves[group] || [];
      const latest = points.at(-1);
      let completed = (latest?.epoch || 0) * stepsPerEpoch;
      if (status.arm === group && Number.isInteger(status.epoch) && status.epoch > 0) {
        const step = status.phase === 'EVALUATE' ? stepsPerEpoch : status.batch || 0;
        completed = Math.max(completed, (status.epoch - 1) * stepsPerEpoch + step);
      }
      const groupState = status.arm === group && (status.phase === 'FAILED' || snapshot.running)
        ? liveState(snapshot, archivedCompleted)
        : epochsPerGroup && latest?.epoch === epochsPerGroup ? '已完成' : completed ? '状态待确认' : '待运行';
      return {group, label, points, latest, completed, groupState};
    });
    const total = records.reduce((sum, record) => sum + record.completed, 0);
    const maximum = groupSteps * records.length;
    const updated = status.time ? `服务器记录 ${liveClock.format(status.time * 1000)}` : '';
    const sync = syncedAt ? `${connected ? '进度快照同步' : '进度快照上次同步'} ${liveClock.format(syncedAt * 1000)}` : '等待服务器记录';
    const metrics = [['train_loss', escape(snapshot.train_label || '训练损失')], ['val_miou', escape(snapshot.validation_label || '验证指标')]];
    const chart = ([metric, name]) => {
      const percent = metric === 'val_miou';
      const series = records.filter(record => record.points.length).map(({group, points}) => ({
        group, points: points.map(point => [point.epoch * stepsPerEpoch, point[metric] * (percent ? 100 : 1)]),
      }));
      return `<article class="sheet chart-panel"><h3>${name}</h3>${series.length
        ? plot(series, {percent, name, palette, showPoints: true}) : '<p class="muted">等待首轮评估</p>'}
        <div class="legend">${series.map(({group}) => `<span data-group="${group}"><svg width="15" height="4" aria-hidden="true"><path d="M0 2h15" stroke="${palette[group].color}" stroke-width="2"/></svg>${palette[group].label}</span>`).join('')}</div></article>`;
    };
    const incomplete = snapshot.missing_points?.length ? ` · ${snapshot.missing_points.length} 个轮末记录暂时不可读` : '';
    const issue = (syncErrors[snapshot.sync_error] || '') + incomplete;
    return `<section class="section live-progress" id="progress"><div class="section-head"><h2>各组轮末进度</h2><span class="muted">${[updated, sync].filter(Boolean).join(' · ')}</span></div>
      <div class="sheet progress-content">${issue ? `<p class="muted" role="status">${escape(issue)}</p>` : ''}
      <p>${[liveState(snapshot, archivedCompleted), livePhase(status, snapshot)].filter(Boolean).join(' · ')}</p>
      <div class="live-total">${maximum ? `<progress aria-label="训练总进度" value="${total}" max="${maximum}"></progress>` : ''}<span class="numeric">${records.length} 组合计 · ${int.format(total)}${maximum ? ` / ${int.format(maximum)}` : ''} 步${epochsPerGroup ? '' : ' · 总轮数未登记'}</span></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="各组训练进度"><table class="run-table"><thead><tr>${['种子', '组别', '状态', '训练步', '最近评估步', escape(snapshot.validation_label || '验证指标')].map(field => `<th scope="col">${escape(field)}</th>`).join('')}</tr></thead>
      <tbody>${records.map(({label, latest, completed, groupState}) => `<tr><td class="numeric">${escape(snapshot.seed ?? "—")}</td><td class="group">${label}</td><td>${statusBadge(({已完成:'COMPLETED',失败:'FAILED',运行中:'RUNNING'})[groupState] || 'UNCONFIRMED', groupState)}</td><td class="numeric">${int.format(completed)}${epochsPerGroup ? ` / ${int.format(groupSteps)}` : ''}</td><td class="numeric">${latest ? int.format(latest.epoch * stepsPerEpoch) : '—'}</td><td class="numeric">${latest ? score(latest.val_miou * 100) : '—'}</td></tr>`).join('')}</tbody></table></div></div>
      </section><section class="section" id="curves"><div class="section-head"><h2>曲线</h2><span class="muted">轮末评估</span></div><div class="chart-layout">${metrics.map(chart).join('')}</div></section>`;
  }

  function results(runs, linkRuns = true, title = '各次运行的登记结果', comparison) {
    const groupName = group => liveGroups[group]?.label || group;
    const shared = key => linkRuns && runs.length && runs[0][key] && runs.every(r=>r[key]===runs[0][key]) ? runs[0][key] : '';
    const group = shared('group'), host = shared('host');
    const note = [group && '组别 '+groupName(group),host && '执行主机 '+host].filter(Boolean).join(' · ');
    const fields = ['运行 ID', !group && '组别', '种子', !host && '执行主机', '状态', '已登记验证结果', '已登记测试结果', '评估检查点'].filter(Boolean);
    if (comparison) fields.push('预算','各自最终差'+comparison.unit,'共同步差'+comparison.unit);
    const metric = (value, formats) => {
      if (Number.isFinite(value)) return score(100*value);
      const fields = Object.entries(value?.metrics || value || {}).filter(([,v])=>Number.isFinite(v));
      return fields.map(([k,v]) => escape(metricName(k))+' '+displayMetric(v,k,formats?.[k])).join(' · ') || '—';
    };
    return `<section class="section"><div class="section-head"><h2>${linkRuns ? title : '本次运行结果'}</h2>${note?`<span class="muted">${escape(note)}</span>`:''}${comparison?.control || ''}</div><div class="sheet table-wrap" tabindex="0" role="region" aria-label="运行与结果"><table class="run-table">
      <thead><tr>${fields.map(field => `<th scope="col">${escape(field)}</th>`).join('')}</tr></thead><tbody>
      ${runs.map(run => {
        const name = escape(run.id || '—');
        const selected = run.selected || {};
        const inheritedCheckpoint = Number.isInteger(run.checkpoint_step)
          ? `继承 ${int.format(run.checkpoint_step)} 步` : '—';
        const checkpoint = selected.epoch
          ? `第 ${selected.epoch} 轮${run.evaluation_step ? ` · ${int.format(run.evaluation_step)} 步` : ''}`
          : Number.isInteger(run.evaluation_step) ? `评估 ${int.format(run.evaluation_step)} 步` + (inheritedCheckpoint === '—' ? '' : ` · ${inheritedCheckpoint}`) : inheritedCheckpoint;
        const testStep = Number.isInteger(run.test_step) && run.test_step!==run.evaluation_step ? `<br>测试 ${int.format(run.test_step)} 步` : '';
        const delta = comparison?.deltas.get(run);
        return `<tr${delta?.isControl?' class="control-group"':''}><td>${linkRuns && run.id ? `<a href="/runs/${encodeURIComponent(run.id)}">${name}</a>` : name}</td>
          ${group?'':`<td class="group">${escape(groupName(run.group) || '—')}</td>`}<td>${escape(run.seed ?? '—')}</td>
          ${host?'':`<td>${escape(run.host || '—')}</td>`}<td>${statusBadge(run.state)}</td>
          <td>${metric(run.validation,run.metric_formats?.validation)}</td><td>${metric(run.test,run.metric_formats?.test)}</td><td>${checkpoint}${testStep}
          ${selected.sha ? `<br><code title="${escape(selected.sha)}">${escape(selected.sha.slice(0, 12))}</code>` : ''}</td>
          ${comparison?`<td>${escape(delta?.budget ?? '—')}</td><td class="delta">${delta?.closing || '—'}</td><td class="delta">${delta?.aligned || '—'}</td>`:''}</tr>`;
      }).join('')}</tbody></table></div></section>`;
  }

  return {plot, status: liveState, phase: livePhase, details: liveDetails, results};
})();
