export async function getTokenPrice(
  mintAddress: string
): Promise<number | null> {
  try {
    const response = await fetch(
      `https://price.jup.ag/v6/price?ids=${mintAddress}`,
      { cache: "no-store" }
    );

    if (!response.ok) {
      return null;
    }

    const data = await response.json();

    return data?.data?.[mintAddress]?.price ?? null;
  } catch {
    return null;
  }
}

export async function getMultipleTokenPrices(
  mintAddresses: string[]
): Promise<Record<string, number | null>> {
  try {
    const ids = mintAddresses.join(",");
    const response = await fetch(`https://price.jup.ag/v6/price?ids=${ids}`, {
      cache: "no-store"
    });

    if (!response.ok) {
      return {};
    }

    const data = await response.json();
    const result: Record<string, number | null> = {};

    for (const mint of mintAddresses) {
      result[mint] = data?.data?.[mint]?.price ?? null;
    }

    return result;
  } catch {
    return {};
  }
}
