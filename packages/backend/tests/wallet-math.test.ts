import test from 'node:test'
import assert from 'node:assert/strict'
import { enrichPosition } from '../src/routes/wallet.ts'
import type { WalletPosition } from '../src/fetchers/graph-fetcher.ts'
import { getUncollectedFeesV3 } from '../src/fetchers/onchain-fetcher.ts'

const token = {symbol:'USDC', decimals:'0'}
const position: WalletPosition = {
  id:'1', owner:'wallet', pool:{id:'pool', token0:token, token1:token, sqrtPrice:String(2n**96n), tick:'0', feeTier:'3000', liquidity:'1000', totalValueLockedUSD:'1000'},
  tickLower:{tickIdx:'-100'}, tickUpper:{tickIdx:'100'}, liquidity:'0',
  depositedToken0:'100', depositedToken1:'50', withdrawnToken0:'100', withdrawnToken1:'50',
  collectedToken0:'107', collectedToken1:'54', historicDepositUSD:300,
}
test('realized fees use close-date prices while both sides of HODL use current prices', () => {
  const p = enrichPosition(position,'v3',0,undefined,{price0:2,price1:1})
  assert.equal(p.collectedFeesUSD,18)
  assert.equal(p.pnlVsHodlUSD,11)
  assert.equal(p.initialValueUSD,300)
  assert.equal(p.hodlValueUSD,150)
})
test('unclaimed principal is counted in assets and excluded from fees', () => {
  const p=enrichPosition({...position,collectedToken0:'70'},'v3',0,{owed0:35n,owed1:0n})
  assert.equal(p.claimableUSD,35)
  assert.equal(p.uncollectedFeesUSD,5)
  assert.equal(p.pnlVsHodlUSD,9)
})
test('a partial withdrawal does not become an impermanent loss', () => {
  const p=enrichPosition({...position,liquidity:'1000',withdrawnToken0:'60',withdrawnToken1:'10'},'v3',0)
  assert.ok(Math.abs(p.ilPercent! - ((p.currentValueUSD+70)/150-1)*100)<1e-10)
})
test('suspect token1 history does not inflate fees or report closed PnL', () => {
  const p=enrichPosition({...position,collectedToken1:'107',suspectSecondCollection:true},'v3',0)
  assert.equal(p.collectedFeesUSD,7)
  assert.equal(p.pnlVsHodlUSD,null)
  assert.equal(p.partialFees,true)
})
test('V3 adds crystallized owed amounts to new growth using the pool tick', async t=>{
  const abi=(...words: bigint[])=>'0x'+words.map(n=>BigInt.asUintN(256,n).toString(16).padStart(64,'0')).join('')
  const q=2n**128n
  const responses=[abi(0n,0n,0n,0n,0n,0n,0n,2n,q,q,7n,11n),abi(2n*q),abi(3n*q),abi(0n,0n,0n,0n),abi(0n,0n,0n,0n),abi(2n**96n,0n)]
  t.mock.method(globalThis,'fetch',async()=>Response.json(responses.map((result,id)=>({id,result}))))
  assert.deepEqual(await getUncollectedFeesV3('base','1','pool',-10,10),{fees0:9n, fees1:15n})
})

import { getAavePosition } from '../src/fetchers/aave-fetcher.ts'
import { getLidoPosition } from '../src/fetchers/lido-fetcher.ts'

test('Aave reads non-collateral deposits and annualizes interest on net equity', async t=>{
  const abi=(...words: bigint[])=>'0x'+words.map(n=>n.toString(16).padStart(64,'0')).join('')
  const ray=10n**27n
  const responses=[
    [abi(0n,0n,0n,0n,0n,0n),abi(32n,1n,16n),abi(17n),abi(0n)],
    [abi(0n,ray,ray/10n,ray,ray/20n,0n,0n,0n,18n,19n,20n),abi(100000000n),abi(0n),abi(6n)],
    [abi(1000000000n),abi(400000000n),abi(0n)],
  ]
  t.mock.method(globalThis,'fetch',async()=>Response.json(responses.shift()!.map((result,id)=>({id,result}))))
  const p=await getAavePosition('0x'+'1'.repeat(40))
  assert.equal(p.netWorthUSD,600)
  assert.equal(p.supplied[0].isCollateral,false)
  assert.ok(Math.abs(p.supplied[0].apy-10.51709)<0.0001)
  assert.ok(Math.abs(p.netAPY!-(1000*10.51709-400*5.12711)/600)<0.0001)
})

test('Lido rewards use the rolling month even if provider totals cover more history', async t=>{
  const now=Math.floor(Date.now()/1000)
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    if (url.includes('/api/rewards')) {
      assert.equal(new URL(url).searchParams.get('onlyRewards'),'true')
      return Response.json({events:[1,40].map(days=>({blockTime:String(now-days*86400),type:'reward',apr:'3',rewards:'1000000000000000',balance:'1000000000000000000',currencyChange:'2'})),totals:{currencyRewards:'500',ethRewards:'1000000000000000000'},stETHCurrencyPrice:{usd:2000}})
    }
    return Response.json({result:'0x0',data:{apr:3}})
  })
  const p=await getLidoPosition('0x'+'2'.repeat(40))
  assert.equal(p.totalRewards30dUSD,2)
  assert.equal(p.totalRewards30dEth,0.001)
})
