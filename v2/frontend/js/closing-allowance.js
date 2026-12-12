export const ranks = ["회원","DT","GD","RD","ED","DD","SDD","CDD","PM","IM"];
const maintenance = {RD:[200000,230000],ED:[400000,600000],DD:[800000,1000000],SDD:[1000000,2000000],CDD:[1500000,3000000],PM:[4000000,4000000],IM:[5000000,5000000]};
export const rdSalesNvLimit = 4_000_000;
const bands = [
  ["DT",30000,400000,.05], ["GD",400000,800000,.08], ["DT",400000,800001,.06],
  ["GD",800000,1500001,.10], ["RD",1500000,rdSalesNvLimit+1,.10],
  ["ED",5000000,12000001,.09], ["DD",20000000,30000001,.07], ["DD",40000000,50000001,.06],
  ["DD",75000000,150000000,3500000], ["DD",150000000,200000000,5000000],
  ["DD",200000000,400000000,7000000], ["CDD",400000000,Infinity,10000000],
];
export function estimateSales(rank, certified, nv) {
  if (!ranks.includes(rank) || nv == null || !Number.isFinite(nv) || nv < 0) return null;
  if (rank === "회원" || nv < 30000) return 0;
  if (nv < 60000 && !ranks.includes(certified)) return null;
  if (nv < 60000 && ranks.indexOf(certified) >= ranks.indexOf("GD")) return 0;
  const eligibleNv = rank === "RD" ? Math.min(nv, rdSalesNvLimit) : nv;
  for (const [minimum, from, until, rate] of bands) {
    if (eligibleNv >= from && eligibleNv < until && ranks.indexOf(rank) >= ranks.indexOf(minimum)) {
      if (rank !== "DT" && minimum === "DT" && from === 400000) continue;
      return rate > 1 ? rate : Math.floor(eligibleNv * Math.round(rate * 100) / 100);
    }
  }
  return null;
}
export function estimateRank(rank, type) {
  if (!ranks.includes(rank)) return null;
  if (!maintenance[rank]) return 0;
  if (!["new","keep"].includes(type)) return null;
  return maintenance[rank][type === "new" ? 0 : 1];
}
