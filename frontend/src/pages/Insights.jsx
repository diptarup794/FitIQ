import { useEffect, useState } from 'react'
import { AlertTriangle, RefreshCcw } from 'lucide-react'
import { api, pct } from '../api'
import { useApp } from '../App.jsx'
import { Calibration, Confusion, HBars } from '../components/charts.jsx'

const MAIN = 'FitIQ (monotone CatBoost + isotonic)'
const ML = { chest: 'Chest', waist: 'Waist', hip: 'Hip', shoulder: 'Shoulder', sleeve: 'Sleeve', inseam: 'Inseam', neck: 'Neck', thigh: 'Thigh' }

export default function Insights() {
  const { notify } = useApp()
  const [m, setM] = useState(null)
  const [graph, setGraph] = useState(null)
  const [refresh, setRefresh] = useState(null)
  const load = () => api.metrics().then(setM)
  useEffect(() => { load(); api.agentGraph().then((g) => setGraph(g.mermaid)) }, [])
  if (!m) return <div className="row"><div className="spinner" /> loading model reports…</div>
  const fit = m.fit, body = m.body, rw = m.realworld
  const o = fit?.ranking?.overall
  const doRefresh = async () => { const r = await api.refresh(); setRefresh(r); notify(`Product intelligence refreshed (${r.products_updated} products)`); load() }

  return (
    <div className="col" style={{ gap: 18 }}>
      <div><span className="kicker">Model governance</span><h1 style={{ marginTop: 6 }}>Model insights & validation</h1>
        <p className="muted" style={{ marginTop: 6 }}>All metrics are computed on held-out people the models never saw. Fit outcomes for the Pantaloons-style catalog are simulated (calibrated to real-world fit rates) - a pilot with real purchase/return data is required before claiming production accuracy.</p></div>

      {o && (
        <div className="grid g4">
          <div className="card kpi"><span className="small muted">Good-fit rate vs size chart</span><b>+{Math.round((o.fitiq.expected_good_fit_rate - o.size_chart.expected_good_fit_rate) * 1000) / 10} pts</b><span className="tiny muted">{pct(o.size_chart.expected_good_fit_rate)} → {pct(o.fitiq.expected_good_fit_rate)} (ceiling {pct(o.oracle.expected_good_fit_rate)})</span></div>
          <div className="card kpi"><span className="small muted">Projected size-return rate</span><b>{pct(o.size_chart.expected_size_return_rate)} → {pct(o.fitiq.expected_size_return_rate)}</b><span className="tiny muted">simulation, assumes 62% of misfits are returned</span></div>
          <div className="card kpi"><span className="small muted">Top-2 size accuracy</span><b>{pct(o.fitiq.top2_accuracy)}</b><span className="tiny muted">top-1 {pct(o.fitiq.top1_accuracy)} · within one size {pct(o.fitiq.within_one_size)}</span></div>
          <div className="card kpi"><span className="small muted">Physics constraint violations</span><b>{fit.monotonicity.p_small_increased_rate + fit.monotonicity.p_large_decreased_rate === 0 ? '0' : pct(fit.monotonicity.p_small_increased_rate)}</b><span className="tiny muted">+2 cm room never raises P(too small)</span></div>
        </div>
      )}

      {o && (
        <div className="grid g2">
          <div className="card">
            <h3>Expected good-fit rate by sizing strategy</h3>
            <HBars highlight="FitIQ" format={pct} max={1} data={[
              { label: 'Generic size chart', value: o.size_chart.expected_good_fit_rate, color: '#b9b0a5' },
              { label: 'Physics rules only', value: o.rules.expected_good_fit_rate, color: '#8a8279' },
              { label: 'CatBoost unconstrained', value: o.multiclass.expected_good_fit_rate, color: '#4a443d' },
              { label: 'FitIQ', value: o.fitiq.expected_good_fit_rate },
              { label: 'Perfect information', value: o.oracle.expected_good_fit_rate, color: '#1f8a5b', dim: true },
            ]} />
            <p className="tiny muted" style={{ marginTop: 10 }}>{fit.ranking.n_customer_product_pairs.toLocaleString()} held-out customer×product pairs. Size-chart shoppers are assumed to know their own chest/waist within ±3 cm - a generous baseline.</p>
          </div>
          <div className="card">
            <h3>What the customer gives us matters</h3>
            <table className="tbl">
              <thead><tr><th>Input</th><th>Size chart</th><th>FitIQ</th><th>Ceiling</th></tr></thead>
              <tbody>
                {Object.entries(fit.ranking.by_capture_and_known_size || {}).map(([k, v]) => (
                  <tr key={k} className={k === 'photo_fs+usual_size' ? 'hl' : ''}>
                    <td>{k.replace('photo_fs', 'Front + side photos').replace('photo_f', 'Front photo').replace('basic', 'Height/weight only').replace('+usual_size', ' + usual size')}</td>
                    <td className="mono">{pct(v.size_chart.expected_good_fit_rate)}</td>
                    <td className="mono" style={{ fontWeight: 700, color: v.fitiq.expected_good_fit_rate > v.size_chart.expected_good_fit_rate ? '#1f8a5b' : '#c2362b' }}>{pct(v.fitiq.expected_good_fit_rate)}</td>
                    <td className="mono muted">{pct(v.oracle.expected_good_fit_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="tiny muted" style={{ marginTop: 8 }}>Honest finding: height/weight alone is worse than a shopper who knows their size - so FitIQ asks for photos or a usual size, and fuses whatever it gets.</p>
          </div>
        </div>
      )}

      {body && (
        <div className="grid g2">
          <div className="card">
            <h3>Model 1 · Body measurements from photos (ANSUR II, n={body.n_test} held-out people)</h3>
            <table className="tbl">
              <thead><tr><th>MAE (cm)</th><th>Front+side</th><th>Front only</th><th>Height/wt</th><th>80% cover</th></tr></thead>
              <tbody>{Object.keys(ML).map((k) => (
                <tr key={k}><td>{ML[k]}</td><td className="mono"><b>{body.variants.photo_fs[k].mae_cm}</b></td><td className="mono">{body.variants.photo_f[k].mae_cm}</td><td className="mono">{body.variants.basic[k].mae_cm}</td><td className="mono muted">{pct(body.variants.photo_fs[k].coverage_80)}</td></tr>
              ))}</tbody>
            </table>
            <p className="tiny muted" style={{ marginTop: 8 }}>Naive ellipse geometry from the same silhouettes: chest {body.baseline_ellipse.chest} cm, waist {body.baseline_ellipse.waist}, hip {body.baseline_ellipse.hip} MAE. Intervals are split-conformal calibrated. Inputs include simulated clothing thickness & camera noise; real-photo accuracy must be validated with tape-measured volunteers.</p>
          </div>
          <div className="card">
            <h3>Fairness · chest / waist / hip MAE by subgroup</h3>
            <table className="tbl">
              <thead><tr><th>Group</th><th>n</th><th>Chest</th><th>Waist</th><th>Hip</th></tr></thead>
              <tbody>{['gender', 'race_group'].flatMap((g) => Object.entries(body.fairness[g] || {}).map(([k, v]) => (
                <tr key={g + k}><td>{k}</td><td className="mono muted">{v.n}</td><td className="mono">{v.chest}</td><td className="mono">{v.waist}</td><td className="mono">{v.hip}</td></tr>
              )))}</tbody>
            </table>
            <p className="tiny muted" style={{ marginTop: 8 }}>ANSUR II is a US Army population; Indian body-shape validation (and skin-tone / lighting robustness of the CV front-end) is a pilot requirement.</p>
          </div>
        </div>
      )}

      {fit && (
        <div className="card">
          <h3>Model 2 · Garment fit classifier (too small / good / too large)</h3>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}>
            <table className="tbl">
              <thead><tr><th>Model</th><th>Macro F1</th><th>Bal. acc</th><th>Log loss</th><th>Brier</th><th>ECE</th></tr></thead>
              <tbody>{Object.entries(fit.classification).map(([k, v]) => (
                <tr key={k} className={k === MAIN ? 'hl' : ''}><td>{k}</td><td className="mono">{v.macro_f1.toFixed(3)}</td><td className="mono">{v.balanced_accuracy.toFixed(3)}</td><td className="mono">{v.log_loss.toFixed(3)}</td><td className="mono">{v.brier.toFixed(3)}</td><td className="mono">{v.ece_p_good.toFixed(3)}</td></tr>
              ))}</tbody>
            </table>
            <div className="row wrap" style={{ alignItems: 'flex-start', gap: 18 }}>
              <div><b className="small">Calibration</b><Calibration curve={fit.classification[MAIN]._calibration_curve} size={210} /></div>
              <div><b className="small">Confusion (row-normalised)</b><Confusion m={fit.classification[MAIN].confusion} /></div>
            </div>
          </div>
          <p className="tiny muted" style={{ marginTop: 8 }}>Test rows: {fit.simulator.n_rows.test.toLocaleString()} (customer × product × size). Oracle = the simulator's own probabilities: the noise ceiling no model can beat. Simulator calibrated so size-chart shoppers get {pct(fit.simulator.self_selection_good_rate)} good fit (real world: ModCloth {pct(fit.simulator.real_world_reference.modcloth_good_rate)}, RentTheRunway {pct(fit.simulator.real_world_reference.rtr_good_rate)}).</p>
        </div>
      )}

      {rw && (
        <div className="grid g2">
          <div className="card">
            <h3>Evidence from 192k real fit outcomes (RentTheRunway)</h3>
            <table className="tbl">
              <thead><tr><th>Features</th><th>Macro F1</th><th>AUC</th></tr></thead>
              <tbody>{Object.entries(rw.rent_the_runway.ablation).map(([k, v]) => (
                <tr key={k} className={k.includes('full') ? 'hl' : ''}><td>{k}</td><td className="mono">{v.macro_f1.toFixed(3)}</td><td className="mono">{v.auc_ovr_macro.toFixed(3)}</td></tr>
              ))}</tbody>
            </table>
            <p className="tiny muted" style={{ marginTop: 8 }}>Temporal split ({rw.rent_the_runway.split}); history features use only earlier reviews. Returning customers macro-F1 {rw.rent_the_runway.returning_customers.macro_f1.toFixed(3)} vs new {rw.rent_the_runway.new_customers.macro_f1.toFixed(3)} - the case for the Feedback Agent.</p>
          </div>
          <div className="card">
            <h3>ModCloth (83k outcomes, customer-grouped split)</h3>
            <table className="tbl">
              <thead><tr><th>Features</th><th>Macro F1</th><th>AUC</th></tr></thead>
              <tbody>{Object.entries(rw.modcloth.ablation).map(([k, v]) => (
                <tr key={k}><td>{k}</td><td className="mono">{v.macro_f1.toFixed(3)}</td><td className="mono">{v.auc_ovr_macro.toFixed(3)}</td></tr>
              ))}</tbody>
            </table>
            <p className="tiny muted" style={{ marginTop: 8 }} dangerouslySetInnerHTML={{ __html: `Honest result: on ModCloth, product history did <b>not</b> help (it has no review dates, so history comes from other shoppers in a random split and transfers poorly). The reliable evidence is RentTheRunway's time-ordered split, where product history gives the largest lift. Real-world fit is noisy without garment measurements either way.` }} />
          </div>
        </div>
      )}

      {fit?.return_risk && (
        <div className="grid g2">
          <div className="card">
            <h3>Model 4 · Size-related return risk</h3>
            <div className="grid g3">
              <div className="kpi"><span className="tiny muted">ROC-AUC</span><b>{fit.return_risk.roc_auc}</b></div>
              <div className="kpi"><span className="tiny muted">PR-AUC</span><b>{fit.return_risk.pr_auc}</b><span className="tiny muted">base rate {pct(fit.return_risk.base_return_rate)}</span></div>
              <div className="kpi"><span className="tiny muted">Precision @ top 10%</span><b>{pct(fit.return_risk.precision_at_top10pct)}</b></div>
            </div>
            <p className="small" style={{ marginTop: 10 }}>Return rate when the customer followed FitIQ: <b>{pct(fit.return_risk.return_rate_followed_rec)}</b> vs <b>{pct(fit.return_risk.return_rate_not_followed)}</b> when they didn't (simulated orders).</p>
            <p className="tiny muted">Baselines: 1 − P(good) AUC {fit.return_risk.baseline_auc_1_minus_p_good}; product return rate AUC {fit.return_risk.baseline_auc_product_rate}. Returns also happen for non-fit reasons, which caps achievable AUC.</p>
          </div>
          <div className="card">
            <h3>Fit model · feature importance</h3>
            <HBars format={(v) => v.toFixed(1)} height={14} data={Object.entries(fit.feature_importance).slice(0, 12).map(([k, v]) => ({ label: k, value: v }))} />
          </div>
        </div>
      )}

      <div className="card">
        <div className="row between wrap">
          <h3 style={{ margin: 0 }}>Product fit intelligence & governed learning loop</h3>
          <button className="btn sm" onClick={doRefresh}><RefreshCcw size={14} /> Refresh from consented feedback</button>
        </div>
        <p className="tiny muted" style={{ margin: '6px 0 10px' }}>{m.counts.fit_outcomes} consented fit outcomes logged · {m.counts.profiles} profiles · {m.counts.orders} orders. Refresh blends new outcomes into product fit rates (Bayesian); full model retraining runs offline via scripts/03 with versioned reports.</p>
        {refresh && <div className="banner good small" style={{ marginBottom: 10 }}>Updated {refresh.products_updated} product(s) from {refresh.outcomes_used} outcomes.</div>}
        <div className="grid g3">
          {['runs_small', 'runs_large', 'cold_start'].map((s) => (
            <div key={s}>
              <b className="small">{s === 'runs_small' ? 'Runs small' : s === 'runs_large' ? 'Runs large' : 'New - no feedback yet'}</b>
              {m.insights.filter((x) => x.status === s).map((x) => (
                <div key={x.id} className="row between small" style={{ padding: '4px 0', borderBottom: '1px solid #e6eeec' }}>
                  <a href={`#/product/${x.id}`}>{x.name}</a>
                  {x.n ? <span className="mono tiny">{pct(x.too_small)} small · {pct(x.too_large)} large</span> : <span className="pill accent">cold start</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="grid g2">
        <div className="card">
          <h3>Agent orchestration (LangGraph, live)</h3>
          <pre className="trace" style={{ whiteSpace: 'pre-wrap', maxHeight: 320, overflow: 'auto' }}>{graph || 'loading…'}</pre>
        </div>
        <div className="card col">
          <h3 className="row" style={{ gap: 8 }}><AlertTriangle size={18} color="#c98a12" /> Limitations we state openly</h3>
          {['Catalog garment measurements, prices and inventory are sample/simulated data - not Pantaloons production specs.',
            'Fit outcomes for the catalog come from a simulator calibrated to real-world fit rates; real purchase, return and feedback data are needed to claim accuracy or return reduction.',
            'Body model trained on ANSUR II (US Army); must be re-validated on an Indian pilot cohort with tape-measured ground truth, across skin tones, clothing and lighting.',
            'A convincing 3D avatar is not proof of accuracy - the parametric avatar visualises the measurements, it does not add information.',
            'Research datasets (RentTheRunway, ModCloth) are used for evidence only; licences must be reviewed before any commercial use.'].map((t) => <div key={t} className="small" style={{ paddingLeft: 10, borderLeft: '3px solid #d9f1ee' }}>{t}</div>)}
        </div>
      </div>
    </div>
  )
}
