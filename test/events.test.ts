import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FACTORY_EVENTS, MARKETPLACE_EVENTS, REGISTRY_EVENTS, STOREFRONT_EVENTS } from "../src/indexer.js";

/**
 * Event-signature drift guard against the unified pluco-core build. Runs
 * when a sibling pluco-core checkout has been built (`forge build`);
 * skipped in a standalone indexer checkout/CI.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const coreOut = resolve(root, process.env.PLUCO_CORE_OUT ?? "../pluco-core/out");
const storefrontArtifact = resolve(coreOut, "PlucoStorefront.sol/PlucoStorefront.json");
const marketplaceArtifact = resolve(coreOut, "PlucoMarketplace.sol/PlucoMarketplace.json");
const registryArtifact = resolve(coreOut, "PlucoRegistry.sol/PlucoRegistry.json");
const factoryArtifact = resolve(coreOut, "PlucoFactory.sol/PlucoFactory.json");
const hasArtifacts = existsSync(storefrontArtifact) && existsSync(marketplaceArtifact);

type AbiEvent = { type: string; name: string; inputs?: Array<{ name: string; type: string; indexed?: boolean }> };

function signature(event: AbiEvent): string {
  const inputs = (event.inputs ?? [])
    .map((i) => `${i.type}${i.indexed ? " indexed" : ""} ${i.name}`)
    .join(",");
  return `${event.name}(${inputs})`;
}

function artifactEvents(path: string): string[] {
  const artifact = JSON.parse(readFileSync(path, "utf8"));
  return (artifact.abi as AbiEvent[]).filter((e) => e.type === "event").map(signature).sort();
}

describe("event alignment with pluco-core", () => {
  it("covers the storefront and marketplace event names", () => {
    const storefront = STOREFRONT_EVENTS.map((e) => e.name);
    const marketplace = MARKETPLACE_EVENTS.map((e) => e.name);
    for (const name of ["RangeReserved", "Mint", "VoucherRedeemed", "VoucherInvalidated", "Transfer", "Withdrawn", "VoucherSignerSet", "RoyaltySet"]) {
      expect(storefront).toContain(name);
    }
    for (const name of ["Listed", "PriceUpdated", "Delisted", "Sold", "OfferMade", "OfferCancelled", "OfferExpired", "OfferAccepted", "Withdrawn", "PaymentTokenSet"]) {
      expect(marketplace).toContain(name);
    }
    expect(REGISTRY_EVENTS.map((e) => e.name)).toContain("CollectionRegistered");
    expect(FACTORY_EVENTS.map((e) => e.name)).toContain("CollectionCreated");
  });

  it.skipIf(!hasArtifacts)("matches every PlucoStorefront event signature in the core artifact", () => {
    expect(STOREFRONT_EVENTS.map((e) => signature(e as AbiEvent)).sort()).toEqual(artifactEvents(storefrontArtifact));
  });

  it.skipIf(!hasArtifacts)("matches every PlucoMarketplace event signature in the core artifact", () => {
    expect(MARKETPLACE_EVENTS.map((e) => signature(e as AbiEvent)).sort()).toEqual(artifactEvents(marketplaceArtifact));
  });

  it.skipIf(!hasArtifacts || !existsSync(registryArtifact))("matches every PlucoRegistry event signature in the core artifact", () => {
    expect(REGISTRY_EVENTS.map((e) => signature(e as AbiEvent)).sort()).toEqual(artifactEvents(registryArtifact));
  });

  it.skipIf(!hasArtifacts || !existsSync(factoryArtifact))("matches every PlucoFactory event signature in the core artifact", () => {
    expect(FACTORY_EVENTS.map((e) => signature(e as AbiEvent)).sort()).toEqual(artifactEvents(factoryArtifact));
  });
});
