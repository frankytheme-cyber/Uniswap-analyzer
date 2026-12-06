import { useEffect, useRef, useState } from 'react'
import { ArrowCounterClockwiseIcon, PauseIcon, PlayIcon } from '@phosphor-icons/react'

type Point = [number, number, number]
type Station = { name: string; at: Point }
const network: Station[] = [
  { name: 'Alice', at: [-3.5, 0, 0.6] },
  { name: 'Nodo A', at: [-0.8, 0, -0.8] },
  { name: 'Nodo B', at: [1.1, 0, 1.65] },
  { name: 'Miner', at: [3, 0, -1.65] },
]
const chain: Station[] = [
  { name: 'Blocco precedente', at: [-2.9, 0, 0.7] },
  { name: 'Il pagamento', at: [0, 0, 0.7] },
  { name: 'Nuovo blocco', at: [2.9, 0, 0.7] },
]
const routes = [[0, 1], [1, 2], [1, 3]]
const duration = [0, 5.4, 3.8, 3.8]
const clamp = (value: number) => Math.min(1, Math.max(0, value))
function ease(value: number) {
  const t = clamp(value)
  return t * t * (3 - 2 * t)
}
function describe(step: number, t: number) {
  if (step === 0) return 'Alice sceglie quanto inviare. Il pagamento è ancora nel suo portafoglio.'
  if (step === 1) {
    if (t < 1.6) return 'Alice firma il pagamento e lo invia al primo nodo.'
    if (t < 3.9) return 'Il nodo controlla la firma e inoltra una copia del pagamento.'
    return 'Anche il miner ha ricevuto il pagamento. È in attesa di un posto in un blocco.'
  }
  if (t < 1.6) return step === 2 ? 'Il miner cerca una soluzione che renda valido il suo blocco.' : 'Un miner prepara il blocco successivo.'
  if (t < 3.2) return 'Soluzione trovata. I nodi controllano il blocco e il suo legame con il precedente.'
  return step === 2 ? 'Il pagamento è nel blocco dorato. Bruno vede la prima conferma.' : 'Un altro blocco si è aggiunto dopo il pagamento. Bruno vede due conferme.'
}

function useTimeline(step: number, replay: number) {
  const [time, setTime] = useState(0)
  const [paused, setPaused] = useState(false)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const elapsed = useRef(0)
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    elapsed.current = 0
    setTime(0)
    setPaused(false)
  }, [step, replay])
  useEffect(() => {
    if (reduced || paused || !duration[step]) return
    let frame = 0
    let previous = 0
    function tick(now: number) {
      if (previous) elapsed.current = Math.min(duration[step], elapsed.current + Math.min(now - previous, 100) / 1000)
      previous = now
      setTime(elapsed.current)
      if (elapsed.current < duration[step]) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [step, replay, paused, reduced])
  return {time: reduced ? duration[step] : time, paused, setPaused, reduced}
}

export default function BitcoinNetwork({ step }: { step: number }) {
  const [angle, setAngle] = useState(18)
  const [replay, setReplay] = useState(0)
  const {time, paused, setPaused, reduced} = useTimeline(step, replay)
  const radians = angle * Math.PI / 180
  function project([x,y,z]: Point) {
    return [260 + 54 * (x*Math.cos(radians) - z*Math.sin(radians)),
      124 + 33 * (x*Math.sin(radians) + z*Math.cos(radians)) - 55*y]
  }
  const polygon = (points: Point[]) => points.map(p => project(p).join(',')).join(' ')
  function cube({name, at}: Station, height: number, r: number, warm: boolean, muted = false, glyph = '') {
    const [x,y,z] = at
    const floor: Point[] = [[x-r,y,z-r],[x+r,y,z-r],[x+r,y,z+r],[x-r,y,z+r]]
    const top: Point[] = floor.map(([x,y,z]) => [x,y+height,z])
    const [tx,ty] = project([x,y+height,z])
    const [sx,sy] = project([x,0,z])
    return <g key={name}>
      <ellipse cx={sx} cy={sy+4} rx={r*68} ry={r*29} fill="#030b13" opacity=".65" />
      <g stroke={muted ? '#60808a' : warm ? '#ffdb8d' : '#9ee1df'} strokeWidth="1.3" strokeLinejoin="round">
        <polygon points={polygon([floor[1],floor[2],top[2],top[1]])} fill={warm?'#97561e':'#254350'} />
        <polygon points={polygon([floor[2],floor[3],top[3],top[2]])} fill={warm?'#c98633':'#406b75'} />
        <polygon points={polygon(top)} fill={muted?'#526e7b':warm?'#ffd27d':'#9edbd5'} />
      </g>
      {glyph && <text x={tx} y={ty+5} textAnchor="middle" fill="#192a32" fontSize="18" fontWeight="bold">{glyph}</text>}
    </g>
  }

  const isChain = step >= 2
  const visibleBlocks = chain.slice(0, Math.max(1, step))
  function label({name, at}: Station) {
    const [x,y] = project(at)
    return <text key={name} x={x} y={y+34} textAnchor="middle" fill="#f3f6f7" stroke="#101e2b" strokeWidth="5" paintOrder="stroke" fontSize="17" fontWeight="600">{name}</text>
  }
  const descent = ease((time-1.6)/1.6)
  const caption = describe(step, time)
  const confirmations = isChain ? step - 2 + Number(time >= 3.2) : 0
  const playing = time < duration[step]
  return <figure className="overflow-hidden rounded-xl border border-slate-700" style={{background:'#101e2b',color:'#f4f8fa'}}>
    <figcaption className="px-4 pt-4 sm:px-6 flex items-baseline justify-between gap-2">
      <strong>La rete Bitcoin</strong>
      <span className="text-xs" style={{color:'#bbccd5'}}>{step === 0 ? 'In preparazione' : step === 1 ? 'In attesa' : confirmations + (confirmations === 1 ? ' conferma' : ' conferme')}</span>
    </figcaption>
    <svg viewBox="0 0 520 430" role="img" aria-label={'La rete Bitcoin e la catena di blocchi. '+caption} className="block w-full max-h-96">
      <defs><pattern id="bitcoin-grid" width="32" height="24" patternUnits="userSpaceOnUse" patternTransform="matrix(1 .26 -1 .55 0 0)">
        <path d="M32 0H0V24" fill="none" stroke="#304655" strokeWidth="1" />
      </pattern></defs>
      <rect width="520" height="430" fill="url(#bitcoin-grid)" opacity=".55" />
      {routes.map(([from,to],i)=>{
        const start = network[from].at, end = network[to].at
        const progress = isChain ? 1 : step===1 ? ease((time-[0,1.8,2.4][i])/1.5) : 0
        const pos: Point = [start[0]+(end[0]-start[0])*progress,0,end[2]*progress+start[2]*(1-progress)]
        const line = [start,end].map(p=>project(p).join(',')).join(' ')
        const [px,py]=project(pos)
        return <g key={to}>
          <polyline points={line} fill="none" stroke="#527180" strokeWidth="2" strokeDasharray="4 5" />
          <polyline points={polygon([start,pos])} stroke="#ffc767" strokeWidth="3" />
          {progress>0 && progress<1 && <g transform={`translate(${px} ${py})`}>
            <circle r="12" fill="#eab75b" opacity=".18"/><rect x="-7" y="-5" width="14" height="10" rx="2" fill="#ffd58d"/><path d="m-6 -4 6 4 6-4" fill="none" stroke="#815329"/>
          </g>}
        </g>
      })}
      {network.map((station,i)=>{
        const received = isChain || (step===1 && time >= [0,1.5,3.3,3.9][i])
        return cube(station, 0.46, 0.35, i===0, i>0 && !received, received && i>0?'✓':'')
      })}
      {network.map(label)}

      <line x2="520" y1="228" y2="228" stroke="#405463"/>
      <text x="16" y="255" fill="#f4f8fa" fontSize="18" fontWeight="600">La catena di blocchi</text>
      <g transform="translate(0 185)">
        {visibleBlocks.slice(1).map((station,i)=>{
          const progress = i===visibleBlocks.length-2 ? ease((time-2.6)/0.6) : 1
          return <polyline key={station.name} points={polygon([chain[i].at,station.at])} pathLength="1" strokeDasharray="1" strokeDashoffset={1-progress} stroke="#f3c06b" strokeWidth="4" />
        })}
        {visibleBlocks.map((station,i)=>{
          const [x,,z] = station.at
          const height = isChain && i===visibleBlocks.length-1 ? 0.93*(1-descent) : 0
          return cube({...station, at:[x,height,z]}, 0.68, 0.48, i===1, false, i===1?'₿':'')
        })}
        {visibleBlocks.map(label)}
      </g>
    </svg>
    <p className="min-h-16 sm:min-h-12 px-4 sm:px-6 py-2 text-sm leading-relaxed" aria-live="polite">{caption}</p>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-700 px-4 py-2 text-xs">
      <label className="flex items-center gap-2">Ruota vista <input type="range" min="8" max="32" value={angle} onChange={e=>setAngle(Number(e.target.value))} className="w-16 accent-amber-400"/></label>
      {step>0 && !reduced && <div className="flex gap-2">
        {playing && <button className="inline-flex items-center gap-1 py-2" onClick={()=>setPaused(!paused)}>{paused?<PlayIcon/>:<PauseIcon/>}{paused?'Riprendi':'Pausa'}</button>}
        <button className="inline-flex items-center gap-1 py-2" onClick={()=>setReplay(n=>n+1)}><ArrowCounterClockwiseIcon/>Rivedi</button>
      </div>}
    </div>
  </figure>
}
