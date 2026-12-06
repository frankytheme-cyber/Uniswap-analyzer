import { Router } from 'express'
import { GraphFetcher, GraphFetcherV4, positionRangeKey } from '../fetchers/graph-fetcher.ts'
import type { Token, WalletPosition } from '../fetchers/graph-fetcher.ts'
import { cache, CACHE_KEYS } from '../cache/cache-manager.ts'
import {
  getUncollectedFeesBatchV3,
  getUncollectedFeesBatchV4,
  resolveV4TokenIds,
} from '../fetchers/onchain-fetcher.ts'
import { getWalletTokens } from '../fetchers/wallet-tokens-fetcher.ts'

const router = Router()

// ── Helpers ───────────────────────────────────────────────────────────────────

const SUPPORTED_CHAINS = ['ethereum', 'arbitrum', 'base', 'polygon']

/** Known stablecoins (lowercase symbols) — fallback to $1 when derivedETH is missing */
const STABLECOINS = new Set([
  'usdt', 'usdc', 'usdc.e', 'dai', 'busd', 'tusd', 'usdp', 'frax', 'lusd',
  'gusd', 'susd', 'usdd', 'pyusd', 'usdbc', 'usdb',
])

/** Returns USD price for a token, falling back to $1 for known stablecoins. */
function tokenPriceUSD(token: Token, ethPriceUSD: number): number {
  const derived = parseFloat(token.derivedETH ?? '0')
  if (derived > 0 && ethPriceUSD > 0) return derived * ethPriceUSD
  // Fallback: stablecoins ≈ $1
  if (STABLECOINS.has(token.symbol.toLowerCase())) return 1
  return 0
}

// Chains that have a V4 subgraph deployed (Arbitrum not yet available)
const V4_CHAINS = new Set(['ethereum', 'base', 'polygon'])

/**
 * Calculates the price of token0 in terms of token1 at a given tick.
 * Formula: price = 1.0001^tick × 10^(decimals0 - decimals1)
 */
function priceAtTick(tick: number, decimals0: string, decimals1: string): number {
  const rawPrice = Math.pow(1.0001, tick)
  const decAdj   = Math.pow(10, parseInt(decimals0) - parseInt(decimals1))
  return rawPrice * decAdj
}

/** Returns true if the position's current tick is within [tickLower, tickUpper). */
function isInRange(position: WalletPosition): boolean {
  const currentTick = parseInt(position.pool.tick)
  const lower       = parseInt(position.tickLower.tickIdx)
  const upper       = parseInt(position.tickUpper.tickIdx)
  return currentTick >= lower && currentTick < upper
}

/** Net token amounts still in the position (deposited - withdrawn). */
function netAmounts(position: WalletPosition): { net0: number; net1: number } {
  const net0 = parseFloat(position.depositedToken0) - parseFloat(position.withdrawnToken0)
  const net1 = parseFloat(position.depositedToken1) - parseFloat(position.withdrawnToken1)
  return { net0, net1 }
}

/**
 * Computes current token amounts in a concentrated liquidity position from
 * the position's liquidity, the pool's sqrtPriceX96, and the tick bounds.
 *
 * Uniswap V3 whitepaper §6.3:
 *   sqrtPrice  = sqrtPriceX96 / 2^96
 *   sqrtLower  = 1.0001^(tickLower/2)
 *   sqrtUpper  = 1.0001^(tickUpper/2)
 *
 *   If currentTick < tickLower (below range → all token0):
 *     amount0 = L × (1/sqrtLower − 1/sqrtUpper)
 *     amount1 = 0
 *   If currentTick ≥ tickUpper (above range → all token1):
 *     amount0 = 0
 *     amount1 = L × (sqrtUpper − sqrtLower)
 *   If in range:
 *     amount0 = L × (1/sqrtPrice − 1/sqrtUpper)
 *     amount1 = L × (sqrtPrice − sqrtLower)
 *
 * Returns human-readable amounts (divided by 10^decimals).
 */
function currentAmounts(
  liquidity: string,
  sqrtPriceX96: string,
  tickLower: number,
  tickUpper: number,
  currentTick: number,
  decimals0: number,
  decimals1: number,
): { amount0: number; amount1: number } {
  const L = parseFloat(liquidity)
  if (L === 0) return { amount0: 0, amount1: 0 }

  const sqrtPrice = parseFloat(sqrtPriceX96) / (2 ** 96)
  const sqrtLower = Math.pow(1.0001, tickLower / 2)
  const sqrtUpper = Math.pow(1.0001, tickUpper / 2)

  let raw0 = 0
  let raw1 = 0

  if (currentTick < tickLower) {
    // Below range: 100% token0
    raw0 = L * (1 / sqrtLower - 1 / sqrtUpper)
  } else if (currentTick >= tickUpper) {
    // Above range: 100% token1
    raw1 = L * (sqrtUpper - sqrtLower)
  } else {
    // In range
    raw0 = L * (1 / sqrtPrice - 1 / sqrtUpper)
    raw1 = L * (sqrtPrice - sqrtLower)
  }

  return {
    amount0: raw0 / Math.pow(10, decimals0),
    amount1: raw1 / Math.pow(10, decimals1),
  }
}

/** Enriches a raw WalletPosition with computed fields and a version tag. */
export function enrichPosition(
  p: WalletPosition,
  version: 'v3' | 'v4',
  ethPriceUSD: number,
  uncollected: { owed0: bigint; owed1: bigint } = { owed0: 0n, owed1: 0n },
  // Historical USD prices (token0/token1) on the position's close date. When
  // provided, collected ("ritirate") fees are valued at this stable historical
  // basis instead of the fluctuating current price.
  collectedFeePricesUSD?: { price0: number; price1: number },
) {
  const { net0, net1 } = netAmounts(p)
  const tickLower = parseInt(p.tickLower.tickIdx)
  const tickUpper = parseInt(p.tickUpper.tickIdx)
  const currentTick = parseInt(p.pool.tick)
  const dec0 = p.pool.token0.decimals
  const dec1 = p.pool.token1.decimals
  const decimals0 = parseInt(dec0)
  const decimals1 = parseInt(dec1)
  const isOpen = p.liquidity !== '0'

  // Token USD prices: derivedETH × ethPriceUSD, with stablecoin fallback
  const token0PriceUSD = tokenPriceUSD(p.pool.token0, ethPriceUSD)
  const token1PriceUSD = tokenPriceUSD(p.pool.token1, ethPriceUSD)

  // Current amounts based on liquidity + price (what the position actually holds now)
  const current = currentAmounts(p.liquidity, p.pool.sqrtPrice, tickLower, tickUpper, currentTick, decimals0, decimals1)

  // Initial capital = what was deposited
  const initialToken0 = parseFloat(p.depositedToken0)
  const initialToken1 = parseFloat(p.depositedToken1)

  // USD values
  const initialValueUSD = initialToken0 * token0PriceUSD + initialToken1 * token1PriceUSD
  const currentValueUSD = current.amount0 * token0PriceUSD + current.amount1 * token1PriceUSD

  const claim0 = Number(uncollected.owed0) / Math.pow(10, decimals0)
  const claim1 = Number(uncollected.owed1) / Math.pow(10, decimals1)
  const gross0 = Number(p.collectedToken0)
  const gross1 = Number(p.collectedToken1)
  const withdrawn0 = Number(p.withdrawnToken0)
  const withdrawn1 = Number(p.withdrawnToken1)
  // V3 tokensOwed includes principal removed from liquidity but still in the NFT.
  const pending0 = version === 'v3' ? Math.min(claim0, Math.max(0, withdrawn0 - gross0)) : 0
  const pending1 = version === 'v3' ? Math.min(claim1, Math.max(0, withdrawn1 - gross1)) : 0
  const uncollected0 = claim0 - pending0
  const uncollected1 = claim1 - pending1
  const uncollectedFeesUSD = uncollected0 * token0PriceUSD + uncollected1 * token1PriceUSD
  const claimableUSD = claim0 * token0PriceUSD + claim1 * token1PriceUSD
  const collected0 = Math.max(0, gross0 - withdrawn0)
  const collected1 = p.suspectSecondCollection ? 0 : Math.max(0, gross1 - withdrawn1)
  // Prefer the historical close-date price so the "ritirate" figure is stable;
  // fall back to current price when historical data is unavailable.
  const collectedFeesUSD = collectedFeePricesUSD
    ? collected0 * collectedFeePricesUSD.price0 + collected1 * collectedFeePricesUSD.price1
    : collected0 * token0PriceUSD + collected1 * token1PriceUSD

  // ── IL (open) / PnL (closed) ──
  const currentPrice = (Number(p.pool.sqrtPrice) / 2 ** 96) ** 2 * 10 ** (decimals0 - decimals1)
  let ilPercent: number | null = null
  let pnlPercent: number | null = null
  let pnlVsHodlUSD: number | null = null


  if (isOpen) {
    // Open position: IL = (LP value / HODL value - 1) × 100
    // This is pure impermanent loss — how much worse the LP is vs holding tokens.
    if (initialValueUSD > 0 && token0PriceUSD > 0 && token1PriceUSD > 0) {
      const withdrawnAtCurrentPrices = withdrawn0 * token0PriceUSD + withdrawn1 * token1PriceUSD
      ilPercent = ((currentValueUSD + withdrawnAtCurrentPrices) / initialValueUSD - 1) * 100
    }
  } else {
    // Closed position: PnL vs HODL = LP performance compared to simply holding tokens.
    // Both sides are valued at CURRENT prices so that token price fluctuations cancel out
    // and we measure pure LP alpha (fees earned minus impermanent loss).
    //   HODL value  = initialToken0 × price0 + initialToken1 × price1
    //   LP value    = (withdrawnToken0 + collectedFees0) × price0
    //               + (withdrawnToken1 + collectedFees1) × price1
    //   PnL vs HODL = (LP value / HODL value − 1) × 100
    const hodlUSD = initialToken0 * token0PriceUSD + initialToken1 * token1PriceUSD
    const lpUSD   = (withdrawn0 + collected0 + uncollected0) * token0PriceUSD
                  + (withdrawn1 + collected1 + uncollected1) * token1PriceUSD
    if (version === 'v3' && !p.suspectSecondCollection && hodlUSD > 0 && token0PriceUSD > 0 && token1PriceUSD > 0) {
      pnlPercent = ((lpUSD / hodlUSD) - 1) * 100
      pnlVsHodlUSD = lpUSD - hodlUSD
    }
  }

  // Dates
  const openedAt  = p.openedAtTimestamp ? new Date(parseInt(p.openedAtTimestamp) * 1000).toISOString() : null
  const closedAt  = !isOpen && p.closedAtTimestamp ? new Date(parseInt(p.closedAtTimestamp) * 1000).toISOString() : null

  return {
    id:               p.id,
    version,
    status:           isOpen ? 'open' as const : 'closed' as const,
    poolId:           p.pool.id,
    token0:           p.pool.token0.symbol,
    token1:           p.pool.token1.symbol,
    feeTier:          parseInt(p.pool.feeTier),
    feeTierPercent:   parseInt(p.pool.feeTier) / 10000,
    tickLower,
    tickUpper,
    priceLower:       priceAtTick(tickLower, dec0, dec1),
    priceUpper:       priceAtTick(tickUpper, dec0, dec1),
    currentPrice,
    liquidity:        p.liquidity,
    inRange:          isOpen ? isInRange(p) : false,
    currentTick,
    openedAt,
    closedAt,
    openTxHash:       p.openTxHash ?? null,
    closeTxHash:      p.closeTxHash ?? null,
    // Initial capital: always prefer historic USD (value at the opening timestamp).
    // Current-price fallback is only a last resort when the subgraph did not expose
    // amountUSD on the mint / ModifyLiquidity event — it does NOT represent the
    // deposited capital, it represents a HODL valuation at "now".
    depositedToken0:  initialToken0,
    depositedToken1:  initialToken1,
    initialValueUSD:  p.historicDepositUSD && p.historicDepositUSD > 0 ? p.historicDepositUSD : initialValueUSD,
    withdrawnToken0:  withdrawn0,
    withdrawnToken1:  withdrawn1,
    withdrawnValueUSD: p.historicWithdrawnUSD && p.historicWithdrawnUSD > 0 ? p.historicWithdrawnUSD : withdrawn0 * token0PriceUSD + withdrawn1 * token1PriceUSD,
    // Current amounts (from liquidity + sqrtPrice)
    currentAmount0:   current.amount0,
    currentAmount1:   current.amount1,
    currentValueUSD,
    claimableUSD,
    hodlValueUSD: initialValueUSD,
    // Legacy net amounts
    netToken0:        net0,
    netToken1:        net1,
    // Fees
    partialFees:      Boolean(p.suspectSecondCollection) || version === 'v4',
    collectedFees0:   collected0,
    collectedFees1:   collected1,
    collectedFeesUSD,
    uncollectedFees0: uncollected0,
    uncollectedFees1: uncollected1,
    uncollectedFeesUSD,
    // IL (open positions) / PnL vs HODL (closed positions)
    ilPercent,
    pnlPercent,
    pnlVsHodlUSD,
    poolTvlUSD:       parseFloat(p.pool.totalValueLockedUSD),
  }
}

// ── Routes ────────────────────────────────────────────────────────────────────

// GET /api/wallet/:chain/:address/positions
// Returns all V3 + V4 LP positions (open + closed) for a wallet on a given chain.
router.get('/:chain/:address/positions', async (req, res) => {
  const { chain, address } = req.params
  const context = { route: 'GET /wallet/:chain/:address/positions', chain, address }

  if (!SUPPORTED_CHAINS.includes(chain)) {
    res.status(400).json({ error: `Unsupported chain: ${chain}. Supported: ${SUPPORTED_CHAINS.join(', ')}` })
    return
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    res.status(400).json({ error: 'Invalid wallet address format (expected 0x + 40 hex chars)' })
    return
  }

  try {
    const v3Fetcher = new GraphFetcher(chain)
    const v4Fetcher = V4_CHAINS.has(chain) ? new GraphFetcherV4(chain) : null

    // Query V3, V4, ETH price, and burn info in parallel
    const [v3Raw, v4Raw, v4TokenIds, ethPriceUSD, burnInfo] = await Promise.all([
      cache.get(
        CACHE_KEYS.walletPositions(chain, address, 'v3'),
        'POOL',
        () => v3Fetcher.getWalletPositions(address),
      ),
      v4Fetcher
        ? cache.get(
            CACHE_KEYS.walletPositions(chain, address, 'v4'),
            'POOL',
            () => v4Fetcher.getWalletPositions(address),
          )
        : Promise.resolve([] as WalletPosition[]),
      v4Fetcher
        ? v4Fetcher.getWalletTokenIds(address)
        : Promise.resolve([] as string[]),
      v3Fetcher.getEthPriceUSD(),
      v3Fetcher.getWalletBurnInfo(address),
    ])

    // Split V3 into open/closed, attach closedAtTimestamp + historicWithdrawnUSD from burn events
    const openV3   = v3Raw.filter((p) => p.liquidity !== '0')
    const seenRanges = new Set<string>()
    const sharedRanges = new Set<string>()
    for (const p of v3Raw) {
      const key = positionRangeKey(p)
      if (seenRanges.has(key)) sharedRanges.add(key)
      seenRanges.add(key)
    }
    const closedV3 = v3Raw.filter((p) => p.liquidity === '0').map((p) => {
      const burnKey = `${p.pool.id}:${p.tickLower.tickIdx}:${p.tickUpper.tickIdx}`
      const burn = sharedRanges.has(burnKey) ? undefined : burnInfo.get(burnKey)
      return burn
        ? { ...p, closedAtTimestamp: burn.timestamp, closeTxHash: burn.txHash, historicWithdrawnUSD: burn.totalAmountUSD }
        : p
    })

    // V4 positions now include both open and closed (liquidity='0')
    const openV4   = v4Raw.filter((p) => p.liquidity !== '0')
    const closedV4 = v4Raw.filter((p) => p.liquidity === '0')

    // ── Historical close-date prices for collected ("ritirate") fees ──
    // Value realized fees at each token's USD price on the day the position
    // closed (a stable, historical figure) rather than the live price, which
    // would make the "ritirate" total drift on every refresh.
    const DAY = 86400
    const tokenDayId = (tokenAddr: string, ts: number) => `${tokenAddr.toLowerCase()}-${Math.floor(ts / DAY)}`

    const closedWithTs = closedV3.filter((p) => p.closedAtTimestamp && p.pool.token0.id && p.pool.token1.id)
    const feePriceIds = Array.from(new Set(
      closedWithTs.flatMap((p) => {
        const ts = parseInt(p.closedAtTimestamp!)
        return [tokenDayId(p.pool.token0.id!, ts), tokenDayId(p.pool.token1.id!, ts)]
      }),
    ))
    const histPrices = feePriceIds.length > 0
      ? await cache.get(
          `wallet-feeprices:${chain}:${address.toLowerCase()}`,
          'DAY_DATAS',
          () => v3Fetcher.getTokenPricesUSDAtDays(feePriceIds),
        )
      : new Map<string, number>()

    // position.id → close-date prices, only when BOTH tokens have historical data
    const closedFeePrices = new Map<string, { price0: number; price1: number }>()
    for (const p of closedWithTs) {
      const ts = parseInt(p.closedAtTimestamp!)
      const price0 = histPrices.get(tokenDayId(p.pool.token0.id!, ts))
      const price1 = histPrices.get(tokenDayId(p.pool.token1.id!, ts))
      if (price0 !== undefined && price1 !== undefined) {
        closedFeePrices.set(p.id, { price0, price1 })
      }
    }

    // ── Compute uncollected fees on-chain ──

    // A zero-liquidity NFT can still have unclaimed balances.
    const v3FeeMap = await getUncollectedFeesBatchV3(chain, v3Raw.filter(p => p.owner.toLowerCase() === address.toLowerCase()).map((p) => ({
      tokenId:     p.id,
      poolAddress: p.pool.id,
      tickLower:   parseInt(p.tickLower.tickIdx),
      tickUpper:   parseInt(p.tickUpper.tickIdx),
    })))

    // V4: resolve tokenIds → (poolId, tickLower, tickUpper) via PositionManager storage,
    // then compute fees via PoolManager extsload
    const v4PoolIds = new Set(openV4.map((p) => p.pool.id))
    const v4Resolved = await resolveV4TokenIds(chain, v4TokenIds, v4PoolIds)

    // Match resolved tokenIds to our aggregated V4 positions
    const v4FeeMap = await getUncollectedFeesBatchV4(chain, v4Resolved)
    const feesByRange = new Map<string, { owed0: bigint; owed1: bigint }>()
    for (const info of v4Resolved) {
      const fee = v4FeeMap.get(info.tokenId)
      if (!fee) continue
      const key = `${info.poolId}:${info.tickLower}:${info.tickUpper}`
      const sum = feesByRange.get(key) ?? { owed0: 0n, owed1: 0n }
      sum.owed0 += fee.fees0
      sum.owed1 += fee.fees1
      feesByRange.set(key, sum)
    }

    // ── Build enriched positions ──

    const positions = [
      // Open V3 with uncollected fees
      ...openV3.map((p) => {
        const uc = v3FeeMap.get(p.id)
        return enrichPosition(p, 'v3', ethPriceUSD, uc ? { owed0: uc.fees0, owed1: uc.fees1 } : undefined)
      }),
      // Closed V3: value realized fees at close-date prices when available.
      ...closedV3.map((p) => {
        const uc = v3FeeMap.get(p.id)
        return enrichPosition(p, 'v3', ethPriceUSD, uc && { owed0: uc.fees0, owed1: uc.fees1 }, closedFeePrices.get(p.id))
      }),
      // Closed V4 (no uncollected fees)
      ...closedV4.map((p) => enrichPosition(p, 'v4', ethPriceUSD)),
      // Open V4 with uncollected fees
      ...openV4.map((p) => enrichPosition(p, 'v4', ethPriceUSD, feesByRange.get(positionRangeKey(p)))),
    ]

    // Sort: open positions first, then closed
    positions.sort((a, b) => {
      if (a.status === 'open' && b.status === 'closed') return -1
      if (a.status === 'closed' && b.status === 'open') return 1
      return 0
    })

    const openPositions   = positions.filter((p) => p.status === 'open')
    const closedPositions = positions.filter((p) => p.status === 'closed')

    // Aggregate total fees across all positions
    const totalUncollectedFeesUSD = positions.reduce((sum, p) => sum + p.uncollectedFeesUSD, 0)
    const totalCollectedFeesUSD   = positions.reduce((sum, p) => sum + p.collectedFeesUSD, 0)
    const totalFeesUSD            = totalUncollectedFeesUSD + totalCollectedFeesUSD

    res.json({
      chain,
      wallet:     address.toLowerCase(),
      positions,
      totalOpen:    openPositions.length,
      totalClosed:  closedPositions.length,
      inRange:      openPositions.filter((p) => p.inRange).length,
      outOfRange:   openPositions.filter((p) => !p.inRange).length,
      v3Count:      positions.filter((p) => p.version === 'v3').length,
      v4Count:      positions.filter((p) => p.version === 'v4').length,
      totalUncollectedFeesUSD,
      totalCollectedFeesUSD,
      totalFeesUSD,
      lastUpdated:  new Date().toISOString(),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(JSON.stringify({ error: message, context, timestamp: new Date().toISOString() }))
    res.status(500).json({ error: message })
  }
})

// ── GET /api/wallet/:chain/:address/tokens ────────────────────────────────────
// Returns native + ERC-20 token balances with USD values.

router.get('/:chain/:address/tokens', async (req, res) => {
  const { chain, address } = req.params
  const context = { route: 'GET /wallet/:chain/:address/tokens', chain, address }

  if (!SUPPORTED_CHAINS.includes(chain)) {
    res.status(400).json({ error: `Unsupported chain: ${chain}. Supported: ${SUPPORTED_CHAINS.join(', ')}` })
    return
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    res.status(400).json({ error: 'Invalid wallet address format (expected 0x + 40 hex chars)' })
    return
  }

  try {
    const result = await cache.get(
      CACHE_KEYS.walletTokens(chain, address),
      'POOL',
      () => getWalletTokens(chain, address),
    )
    res.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(JSON.stringify({ error: message, context, timestamp: new Date().toISOString() }))
    res.status(500).json({ error: message })
  }
})

export default router
