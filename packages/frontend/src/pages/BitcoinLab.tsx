import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeftIcon, ArrowRightIcon, ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import BitcoinNetwork from '../components/learn/BitcoinNetwork'
import SEO from '../components/SEO'
import Footer from '../components/Footer'

const stages = [
  { title: 'Quanto manda Alice a Bruno?', body: 'Alice ha 100.000 satoshi a disposizione. Muovi il cursore per scegliere la parte che va a Bruno. Alice tiene il resto, tolti 500 satoshi di commissione.', action: 'Firma e invia' },
  { title: 'Come si diffonde il pagamento?', body: 'Con la firma digitale Alice autorizza il pagamento. I computer della rete, chiamati nodi, controllano che possa spendere quei soldi. Poi passano il messaggio ad altri nodi.', action: 'Simula il mining' },
  { title: 'Quando arriva la prima conferma?', body: 'Un miner raccoglie più pagamenti in un blocco e prova tanti numeri finché trova una soluzione valida. Quando la rete accetta il blocco con il pagamento di Alice, Bruno ha una conferma.', action: 'Aggiungi il blocco successivo' },
  { title: 'Perché aspettare un altro blocco?', body: 'Ogni nuovo blocco contiene un riferimento al precedente. Per cambiare il pagamento bisognerebbe rifare anche il lavoro dei blocchi che lo seguono. Per Bruno, ogni conferma in più rende il pagamento più difficile da annullare.', action: 'Prova un altro importo' },
]
const format = (n: number) => n.toLocaleString('it-IT')

export default function BitcoinLab() {
  const [step, setStep] = useState(0)
  const [amount, setAmount] = useState(35000)
  const stage = stages[step]
  const last = step === stages.length-1
  const amounts = [
    {label:'A Bruno', value:amount, color:'#e5a944'},
    {label:'Resto ad Alice', value:99500-amount, color:'#5a9494'},
    {label:'Commissione', value:500, color:'#9b91ab'},
  ]
  return <>
    <SEO title="Simulatore di un pagamento Bitcoin" description="Segui un pagamento dalla firma alle conferme sulla blockchain." />
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6" style={{color:'var(--text-primary)'}}>
      <Link to="/learn/blockchain" className="text-sm underline underline-offset-4">← Bitcoin e Proof of Work</Link>
      <h1 className="mt-6 text-3xl sm:text-4xl font-bold tracking-tight">Il viaggio di un pagamento Bitcoin</h1>
      <p className="mt-2 mb-6">Segui Alice mentre paga Bruno in satoshi (sat), le piccole unità del bitcoin.</p>
      <section className="rounded-2xl border p-4 sm:p-6" style={{background:'var(--bg-surface)', borderColor:'var(--border)'}}>
        <BitcoinNetwork step={step} />
        <div aria-live="polite" className="mt-4">
          <p className="text-sm" style={{color:'var(--text-muted)'}}>Passaggio {step+1} di 4</p>
          <h2 className="my-1 text-2xl font-semibold">{stage.title}</h2>
          <p className="mb-4 max-w-prose leading-relaxed">{stage.body}</p>
        </div>
        {step===0 && <div className="mb-4">
          <label htmlFor="sats" className="flex items-baseline justify-between gap-3 text-sm">Importo per Bruno
            <strong className="text-lg tabular-nums">{format(amount)} sat</strong>
          </label>
          <input id="sats" type="range" min={500} max={99500} step={500} value={amount} onChange={e=>setAmount(Number(e.target.value))} className="w-full accent-amber-500" aria-valuetext={format(amount)+' satoshi'} />
        </div>}
        <div className="my-4 flex flex-wrap items-center justify-between gap-3">
          {step>0 && <button className="flex items-center gap-2 text-sm py-2" onClick={()=>setStep(step-1)}><ArrowLeftIcon/>Indietro</button>}
          <button className="ml-auto flex items-center justify-center gap-2 rounded-lg bg-amber-400 px-4 py-3 font-semibold hover:bg-amber-300" style={{color:'#211708'}} onClick={()=>setStep(last ? 0 : step+1)}>
            {stage.action}{last?<ArrowCounterClockwiseIcon/>:<ArrowRightIcon/>}
          </button>
        </div>
        <div className="border-t pt-4" style={{borderColor:'var(--border)'}}>
          <h3 className="font-semibold text-sm">Come si dividono i 100.000 sat di Alice</h3>
          <div className="my-3 flex h-2 overflow-hidden rounded-full" aria-hidden>{amounts.map(item=><span key={item.label} style={{width:item.value/1000+'%',background:item.color}} />)}</div>
          <dl className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-sm">{amounts.map(item=><div key={item.label}><dt>{item.label}</dt><dd className="font-semibold tabular-nums">{format(item.value)} sat</dd></div>)}</dl>
        </div>
      </section>
    </main><Footer />
  </>
}
