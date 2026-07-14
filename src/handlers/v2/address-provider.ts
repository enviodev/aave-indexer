import { type EvmOnEventContext, indexer, type Entity, type ContractToPoolMapping, type PoolConfigurationHistoryItem } from "envio";
import {
  getProtocol,
  getContractMappingId,
  getPoolByContract,
  createMapContractToPool,
  getOrInitPriceOracle,
} from "../../helpers/v3/initializers";
import { getHistoryEntityId } from "../../utils/id-generation";
import { ZERO_BI } from "../../utils/constants";

type Pool = Entity<"Pool">;

// ─── Helper: save pool config history snapshot ───────────────────────────────

function saveV2PoolConfigHistory(
  pool: Pool,
  chainId: number,
  blockNumber: number,
  txHash: string,
  logIndex: number,
  timestamp: number,
  context: EvmOnEventContext
): void {
  const historyId = `${pool.id}:${getHistoryEntityId(chainId, blockNumber, txHash, logIndex)}`;
  const history: PoolConfigurationHistoryItem = {
    id: historyId,
    active: pool.active,
    pool_id: pool.id,
    lendingPool: pool.pool ?? undefined,
    lendingPoolCollateralManager: pool.poolCollateralManager ?? undefined,
    lendingPoolConfiguratorImpl: pool.poolConfiguratorImpl ?? undefined,
    lendingPoolImpl: pool.poolImpl ?? undefined,
    lendingPoolConfigurator: pool.poolConfigurator ?? undefined,
    proxyPriceProvider: pool.proxyPriceProvider ?? undefined,
    lendingRateOracle: pool.lendingRateOracle ?? undefined,
    configurationAdmin: pool.configurationAdmin ?? undefined,
    timestamp,
  };
  context.PoolConfigurationHistoryItem.set(history);
}

// ─── LendingPoolAddressesProviderRegistry ───────────────────────────────────

indexer.contractRegister(
  { contract: "LendingPoolAddressesProviderRegistry", event: "AddressesProviderRegistered" },
  async ({ event, context }) => {
    context.chain.LendingPoolAddressesProvider.add(event.params.newAddress);
  }
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProviderRegistry", event: "AddressesProviderRegistered" },
  async ({ event, context }) => {
    const chainId = event.chainId;
    const address = event.params.newAddress.toLowerCase();
    const poolId = `${chainId}-${address}`;

    const existing = await context.Pool.get(poolId);
    if (existing) return;

    const protocol = await getProtocol(chainId, context);

    const pool: Pool = {
      id: poolId,
      protocol_id: protocol.id,
      addressProviderId: ZERO_BI,
      active: true,
      paused: false,
      lastUpdateTimestamp: event.block.timestamp,
      pool: undefined,
      poolCollateralManager: undefined,
      poolConfiguratorImpl: undefined,
      poolImpl: undefined,
      poolDataProviderImpl: undefined,
      poolConfigurator: undefined,
      proxyPriceProvider: undefined,
      bridgeProtocolFee: undefined,
      flashloanPremiumTotal: undefined,
      flashloanPremiumToProtocol: undefined,
      lendingRateOracle: undefined,
      configurationAdmin: undefined,
      emergencyAdmin: undefined,
      ethereumAddress: undefined,
    };
    context.Pool.set(pool);

    const mapping: ContractToPoolMapping = {
      id: getContractMappingId(chainId, address),
      pool_id: poolId,
    };
    context.ContractToPoolMapping.set(mapping);
  }
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProviderRegistry", event: "AddressesProviderUnregistered" },
  async ({ event, context }) => {
    const chainId = event.chainId;
    const address = event.params.newAddress.toLowerCase();
    const poolId = `${chainId}-${address}`;

    const pool = await context.Pool.get(poolId);
    if (!pool) return;
    context.Pool.set({ ...pool, active: false, lastUpdateTimestamp: event.block.timestamp });
  }
);

// ─── LendingPoolAddressesProvider ───────────────────────────────────────────

indexer.contractRegister(
  { contract: "LendingPoolAddressesProvider", event: "ProxyCreated" },
  async ({ event, context }) => {
  const id = event.params.id.toString();
  if (id === "LENDING_POOL_CONFIGURATOR") {
    context.chain.LendingPoolConfigurator.add(event.params.newAddress);
  } else if (id === "LENDING_POOL") {
    context.chain.LendingPool.add(event.params.newAddress);
  }
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "ProxyCreated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const id = event.params.id.toString();
  const proxyAddress = event.params.newAddress.toLowerCase();

  if (id !== "LENDING_POOL_CONFIGURATOR" && id !== "LENDING_POOL") return;

  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;

  const pool = await context.Pool.get(poolId);
  if (!pool) return;

  const field = id === "LENDING_POOL_CONFIGURATOR" ? "poolConfigurator" : "pool";
  const updatedPool = { ...pool, [field]: proxyAddress, lastUpdateTimestamp: event.block.timestamp };
  context.Pool.set(updatedPool);

  await createMapContractToPool(chainId, proxyAddress, poolId, context);

  saveV2PoolConfigHistory(
    updatedPool,
    chainId,
    event.block.number,
    event.transaction?.hash ?? "",
    event.logIndex,
    event.block.timestamp,
    context
  );
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "AddressSet" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const id = event.params.id.toString();
  const newAddress = event.params.newAddress.toLowerCase();

  const fieldMap: Record<string, string> = {
    LENDING_POOL: "pool",
    LENDING_POOL_CONFIGURATOR: "poolConfigurator",
    POOL_ADMIN: "configurationAdmin",
    EMERGENCY_ADMIN: "emergencyAdmin",
    COLLATERAL_MANAGER: "poolCollateralManager",
    PRICE_ORACLE: "proxyPriceProvider",
    LENDING_RATE_ORACLE: "lendingRateOracle",
    LENDING_POOL_CONFIGURATOR_IMPL: "poolConfiguratorImpl",
    LENDING_POOL_IMPL: "poolImpl",
  };

  const field = fieldMap[id];
  if (!field) return;

  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;

  const pool = await context.Pool.get(poolId);
  if (!pool) return;

  const updatedPool = { ...pool, [field]: newAddress, lastUpdateTimestamp: event.block.timestamp };
  context.Pool.set(updatedPool);

  saveV2PoolConfigHistory(
    updatedPool,
    chainId,
    event.block.number,
    event.transaction?.hash ?? "",
    event.logIndex,
    event.block.timestamp,
    context
  );
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "LendingPoolUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, poolImpl: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "LendingPoolConfiguratorUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, poolConfiguratorImpl: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "LendingPoolCollateralManagerUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, poolCollateralManager: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "PriceOracleUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  const newOracle = event.params.newAddress.toLowerCase();
  context.Pool.set({ ...pool, proxyPriceProvider: newOracle, lastUpdateTimestamp: event.block.timestamp });
  await getOrInitPriceOracle(newOracle, chainId, context);
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "LendingRateOracleUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, lendingRateOracle: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "ConfigurationAdminUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, configurationAdmin: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);

indexer.onEvent(
  { contract: "LendingPoolAddressesProvider", event: "EmergencyAdminUpdated" },
  async ({ event, context }) => {
  const chainId = event.chainId;
  const poolId = await getPoolByContract(chainId, event.srcAddress, context).catch(() => null);
  if (!poolId) return;
  const pool = await context.Pool.get(poolId);
  if (!pool) return;
  context.Pool.set({ ...pool, emergencyAdmin: event.params.newAddress.toLowerCase(), lastUpdateTimestamp: event.block.timestamp });
}
);
