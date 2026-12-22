// Lightweight SVG charts (no chart library dependency).

export function HBars({ data, max, format = (v) => v, highlight, height = 26, color = '#16130f' }) {
  const m = max ?? Math.max(...data.map((d) => d.value)) * 1.05
  return (
    <div className="col" style={{ gap: 8 }}>
      {data.map((d) => (
        <div key={d.label} style={{ display: 'grid', gridTemplateColumns: '170px 1fr 64px', gap: 10, alignItems: 'center' }}>
          <div className="small" style={{ fontWeight: d.label === highlight ? 700 : 500 }}>{d.label}</div>
          <div style={{ background: '#e9f1ef', borderRadius: 6, height }}>
            <div style={{ width: `${Math.max(0, (d.value / m) * 100)}%`, height: '100%', borderRadius: 6, background: d.color || (d.label === highlight ? '#009b90' : color), opacity: d.dim ? 0.35 : 1 }} />
          </div>
          <div className="small mono" style={{ textAlign: 'right', fontWeight: 700 }}>{format(d.value)}</div>
        </div>
      ))}
    </div>
  )
}

export function Calibration({ curve, size = 240, label = 'P(good fit)' }) {
  if (!curve?.length) return null
  const pad = 30, w = size, h = size
  const x = (v) => pad + v * (w - pad - 8), y = (v) => h - pad - v * (h - pad - 8)
  return (
    <svg width={w} height={h} style={{ maxWidth: '100%' }}>
      <rect x={pad} y={8} width={w - pad - 8} height={h - pad - 8} fill="#f5faf9" />
      <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="#bbb" strokeDasharray="4 4" />
      <polyline fill="none" stroke="#009b90" strokeWidth="2.5" points={curve.map((c) => `${x(c.predicted)},${y(c.observed)}`).join(' ')} />
      {curve.map((c, i) => <circle key={i} cx={x(c.predicted)} cy={y(c.observed)} r={Math.min(7, 2 + Math.sqrt(c.n) / 25)} fill="#009b90" opacity=".8" />)}
      {[0, 0.5, 1].map((t) => (
        <g key={t}>
          <text x={x(t)} y={h - 12} fontSize="10" textAnchor="middle" fill="#8a8279">{t}</text>
          <text x={pad - 6} y={y(t) + 3} fontSize="10" textAnchor="end" fill="#8a8279">{t}</text>
        </g>
      ))}
      <text x={w / 2 + 10} y={h - 1} fontSize="10" textAnchor="middle" fill="#4a443d">predicted {label}</text>
    </svg>
  )
}

export function Confusion({ m, labels = ['Too small', 'Good', 'Too large'] }) {
  if (!m) return null
  const tot = m.map((r) => r.reduce((a, b) => a + b, 0))
  return (
    <table className="tbl" style={{ maxWidth: 360 }}>
      <thead><tr><th>true \ pred</th>{labels.map((l) => <th key={l}>{l}</th>)}</tr></thead>
      <tbody>
        {m.map((r, i) => (
          <tr key={i}>
            <td style={{ fontWeight: 600 }}>{labels[i]}</td>
            {r.map((v, j) => {
              const p = v / tot[i]
              return <td key={j} style={{ background: `rgba(${i === j ? '31,138,91' : '237,28,36'},${Math.min(0.85, p * 0.9)})`, color: p > 0.5 ? '#fff' : 'inherit', textAlign: 'center' }}>{Math.round(p * 100)}%</td>
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function Stacked({ small, good, large, height = 12 }) {
  return (
    <div className="stack" style={{ height }}>
      <div className="s-small" style={{ width: `${small * 100}%` }} />
      <div className="s-good" style={{ width: `${good * 100}%` }} />
      <div className="s-large" style={{ width: `${large * 100}%` }} />
    </div>
  )
}
