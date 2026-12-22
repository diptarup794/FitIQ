import { useState } from 'react'
// Simple, original SVG garment illustrations (no product photography needed for the demo).
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16)
  const r = Math.max(0, Math.min(255, (n >> 16) + amt)), g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt)), b = Math.max(0, Math.min(255, (n & 255) + amt))
  return `rgb(${r},${g},${b})`
}

const SHAPES = {
  shirt: (c, d, fit) => {
    const w = fit === 'oversized' ? 12 : fit === 'relaxed' ? 6 : fit === 'slim' ? -4 : 0
    return (
      <g>
        <path d={`M${70 - w} 40 L100 30 L130 40 L${168 + w} 70 L${156 + w} 100 L${138 + w / 2} 88 L${138 + w / 2} 190 L${62 - w / 2} 190 L${62 - w / 2} 88 L${44 - w} 100 L${32 - w} 70 Z`} fill={c} stroke={d} strokeWidth="2" strokeLinejoin="round" />
        <path d="M88 32 L100 52 L112 32" fill="none" stroke={d} strokeWidth="2" />
        <line x1="100" y1="52" x2="100" y2="190" stroke={d} strokeWidth="1.5" strokeDasharray="1 0" />
        {[70, 95, 120, 145, 170].map((y) => <circle key={y} cx="104" cy={y} r="2" fill={d} />)}
        <path d="M70 120 L90 120" stroke={d} strokeWidth="1.5" opacity=".6" />
      </g>
    )
  },
  tshirt: (c, d, fit) => {
    const w = fit === 'oversized' ? 14 : fit === 'relaxed' ? 6 : fit === 'slim' ? -4 : 0
    return (
      <g>
        <path d={`M${72 - w} 38 Q100 50 ${128 + w} 38 L${162 + w} 62 L${150 + w} 88 L${136 + w / 2} 80 L${136 + w / 2} 182 L${64 - w / 2} 182 L${64 - w / 2} 80 L${50 - w} 88 L${38 - w} 62 Z`} fill={c} stroke={d} strokeWidth="2" strokeLinejoin="round" />
        <path d="M86 40 Q100 56 114 40" fill="none" stroke={d} strokeWidth="2.5" />
      </g>
    )
  },
  kurta: (c, d, fit) => {
    const w = fit === 'relaxed' ? 16 : fit === 'slim' ? -2 : 6
    return (
      <g>
        <path d={`M74 30 L100 24 L126 30 L160 56 L150 104 L136 92 L${140 + w} 200 L${60 - w} 200 L64 92 L50 104 L40 56 Z`} fill={c} stroke={d} strokeWidth="2" strokeLinejoin="round" />
        <path d="M92 26 L100 70 L108 26" fill="none" stroke={d} strokeWidth="2" />
        <path d={`M${66 - w / 2} 150 Q100 160 ${134 + w / 2} 150`} fill="none" stroke={shade('#ffffff', -40)} strokeWidth="3" opacity=".55" />
        <path d={`M${62 - w} 190 Q100 198 ${138 + w} 190`} fill="none" stroke={shade('#ffffff', -40)} strokeWidth="3" opacity=".55" />
      </g>
    )
  },
  jeans: (c, d, fit) => {
    const w = fit === 'oversized' ? 16 : fit === 'relaxed' ? 9 : fit === 'slim' ? -6 : 2
    return (
      <g>
        <path d={`M66 26 L134 26 L${142 + w} 200 L${108 + w / 3} 200 L100 82 L${92 - w / 3} 200 L${58 - w} 200 Z`} fill={c} stroke={d} strokeWidth="2" strokeLinejoin="round" />
        <rect x="66" y="26" width="68" height="10" fill={d} opacity=".35" />
        <path d="M74 38 Q80 56 96 50" fill="none" stroke={shade('#f2c14e', 0)} strokeWidth="1.5" />
        <path d="M126 38 Q120 56 104 50" fill="none" stroke={shade('#f2c14e', 0)} strokeWidth="1.5" />
        <line x1="100" y1="36" x2="100" y2="74" stroke={d} strokeWidth="1.5" />
      </g>
    )
  },
  dress: (c, d, fit) => {
    const w = fit === 'oversized' ? 28 : fit === 'relaxed' ? 18 : fit === 'slim' ? -8 : 10
    return (
      <g>
        <path d={`M80 28 L92 34 Q100 42 108 34 L120 28 L128 62 Q118 84 120 96 L${152 + w} 200 L${48 - w} 200 L80 96 Q82 84 72 62 Z`} fill={c} stroke={d} strokeWidth="2" strokeLinejoin="round" />
        <path d="M80 96 Q100 104 120 96" fill="none" stroke={d} strokeWidth="2" />
      </g>
    )
  },
}

export default function ProductArt({ product, size = 200 }) {
  // real AW-26 product photo when available; drawn art as fallback (offline / broken link)
  const photo = product.vision?.photo || (product.image ? `/api/products/${product.id}/photo` : null)
  const [imgOk, setImgOk] = useState(Boolean(photo))
  if (photo && imgOk) {
    return (
      <img src={photo} alt={product.name} loading="lazy" referrerPolicy="no-referrer" onError={() => setImgOk(false)}
        style={{ width: size, height: size * 1.1, objectFit: 'cover', objectPosition: 'center 20%', borderRadius: 10, background: '#f4f5f7', display: 'block' }} />
    )
  }
  const cat = product.category
  const kind = cat.includes('tshirt') || cat.includes('top') ? 'tshirt' : cat.includes('kurta') ? 'kurta' : cat.includes('jeans') || cat.includes('chinos') ? 'jeans' : cat.includes('dress') ? 'dress' : 'shirt'
  const c = product.colour_hex || '#888888'
  const d = shade(c, -45)
  return (
    <svg viewBox="0 0 200 220" width={size} height={size * 1.1} role="img" aria-label={product.name}>
      <ellipse cx="100" cy="208" rx="62" ry="6" fill="#000" opacity=".06" />
      {SHAPES[kind](c, d, product.fit_type)}
    </svg>
  )
}
