// 앤텔레콤 요금제 목록(plan_k.json 59개·plan_l.json 15개)을 정리한 표.
// short는 고객 이름·연락처에 붙는 짧은 표기다. 마음에 안 들면 이 파일에서 직접 고치면 된다.
export const PLANS = [
  { network: "LG U+", short: "464", name: "L망 5G 선불 20GB+", price: 46400, pay: "선불" },
  { network: "LG U+", short: "후불100분", name: "L망후불 100분 15GB+", price: 28500, pay: "후불" },
  { network: "LG U+", short: "후불300분", name: "L망후불 300분 15GB+", price: 30600, pay: "후불" },
  { network: "LG U+", short: "후불11G+2G", name: "L망후불 11GB+일2GB", price: 36700, pay: "후불" },
  { network: "LG U+", short: "396", name: "L망 선불396 10.3GB", price: 39600, pay: "선불" },
  { network: "LG U+", short: "후불매일5G", name: "L망후불 매일 5GB+", price: 43200, pay: "후불" },
  { network: "LG U+", short: "후불7G", name: "L망후불 7GB+", price: 17900, pay: "후불" },
  { network: "LG U+", short: "2.5", name: "L망 선불 데이터 2.5GB", price: 17000, pay: "선불" },
  { network: "LG U+", short: "300분", name: "L망 선불 300분", price: 20800, pay: "선불" },
  { network: "LG U+", short: "라이트", name: "L망 선불 300MB 라이트", price: 33000, pay: "선불" },
  { network: "LG U+", short: "기본1", name: "L망 선불 LTE기본1", price: 12100, pay: "선불" },
  { network: "LG U+", short: "15G", name: "L망 선불 데이터15G", price: 49500, pay: "선불" },
  { network: "LG U+", short: "770", name: "L망 선불 770", price: 77000, pay: "선불" },
  { network: "LG U+", short: "396국제", name: "L망 선불 396(국제)", price: 48400, pay: "선불" },
  { network: "LG U+", short: "770국제", name: "L망 선불 770(국제)", price: 85800, pay: "선불" },
  { network: "KT", short: "후불7G네이버", name: "앤텔레콤 K망 7GB+(네이버페이)", price: 21100, pay: "후불" },
  { network: "KT", short: "후불10G네이버", name: "앤텔레콤 K망 10GB+(네이버페이)", price: 23800, pay: "후불" },
  { network: "KT", short: "후불15G네이버", name: "앤텔레콤 K망 15GB+(네이버페이)", price: 25800, pay: "후불" },
  { network: "KT", short: "후불100분15G네이버", name: "앤텔레콤 K망 100분/15GB+(네이버페이)", price: 31700, pay: "후불" },
  { network: "KT", short: "후불300분15G네이버", name: "앤텔레콤 K망 300분/15GB+(네이버페이)", price: 33800, pay: "후불" },
  { network: "KT", short: "후불11G+2G네이버", name: "앤텔레콤 K망 11GB+일2GB(네이버페이)", price: 39900, pay: "후불" },
  { network: "KT", short: "후불100G네이버", name: "앤텔레콤 K망 100GB+(네이버페이)", price: 45500, pay: "후불" },
  { network: "KT", short: "후불7G쿠팡", name: "앤텔레콤 K망 7GB+(쿠팡캐쉬)", price: 21100, pay: "후불" },
  { network: "KT", short: "후불11G+2G쿠팡", name: "앤텔레콤 K망 11GB+일2GB(쿠팡캐쉬)", price: 39900, pay: "후불" },
  { network: "KT", short: "후불100G쿠팡", name: "앤텔레콤 K망 100GB+(쿠팡캐쉬)", price: 45500, pay: "후불" },
  { network: "KT", short: "후불7G다이소", name: "앤텔레콤 K망 7GB+(다이소)", price: 21100, pay: "후불" },
  { network: "KT", short: "후불10G다이소", name: "앤텔레콤 K망 10GB+(다이소)", price: 23800, pay: "후불" },
  { network: "KT", short: "후불15G다이소", name: "앤텔레콤 K망 15GB+(다이소)", price: 25800, pay: "후불" },
  { network: "KT", short: "후불100분15G다이소", name: "앤텔레콤 K망 100분/15GB+(다이소)", price: 31700, pay: "후불" },
  { network: "KT", short: "후불300분15G다이소", name: "앤텔레콤 K망 300분/15GB(다이소)", price: 33800, pay: "후불" },
  { network: "KT", short: "후불11G+2G다이소", name: "앤텔레콤 K망 11GB+일2GB(다이소)", price: 39900, pay: "후불" },
  { network: "KT", short: "후불100G다이소", name: "앤텔레콤 K망 100GB+(다이소)", price: 45500, pay: "후불" },
  { network: "KT", short: "후불7G밀리", name: "앤텔레콤 K망 플랫폼 7GB+(밀리의서재)", price: 19500, pay: "후불" },
  { network: "KT", short: "후불10G밀리", name: "앤텔레콤 K망 플랫폼 10GB+(밀리의서재)", price: 22300, pay: "후불" },
  { network: "KT", short: "후불15G밀리", name: "앤텔레콤 K망 15GB+(밀리의서재)", price: 23500, pay: "후불" },
  { network: "KT", short: "후불100분15G밀리", name: "앤텔레콤 K망 플랫폼 100분/15GB+(밀리의서재)", price: 29300, pay: "후불" },
  { network: "KT", short: "후불300분15G밀리", name: "앤텔레콤 K망 300분/15GB+(밀리의서재)", price: 31500, pay: "후불" },
  { network: "KT", short: "후불11G+2G밀리", name: "앤텔레콤 K망 플랫폼 11GB+일2GB(밀리의서재)", price: 37500, pay: "후불" },
  { network: "KT", short: "후불100G밀리", name: "앤텔레콤 K망 100GB+(밀리의서재)", price: 43200, pay: "후불" },
  { network: "KT", short: "후불7G올영", name: "앤텔레콤 K망 7GB+(올리브영)", price: 21100, pay: "후불" },
  { network: "KT", short: "후불10G올영", name: "앤텔레콤 K망 10GB+(올리브영)", price: 23800, pay: "후불" },
  { network: "KT", short: "후불15G올영", name: "앤텔레콤 K망 15GB+(올리브영)", price: 25800, pay: "후불" },
  { network: "KT", short: "후불100분15G올영", name: "앤텔레콤 K망 100분/15GB+(올리브영)", price: 31700, pay: "후불" },
  { network: "KT", short: "후불300분15G올영", name: "앤텔레콤 K망 300분/15GB(올리브영)", price: 33800, pay: "후불" },
  { network: "KT", short: "후불11G+2G올영", name: "앤텔레콤 K망 11GB+일2GB(올리브영)", price: 39900, pay: "후불" },
  { network: "KT", short: "후불100G올영", name: "앤텔레콤 K망 100GB+(올리브영)", price: 45500, pay: "후불" },
  { network: "KT", short: "후불7GCU", name: "앤텔레콤 K망 7GB+(CU)", price: 19500, pay: "후불" },
  { network: "KT", short: "후불10GCU", name: "앤텔레콤 K망 10GB+(CU)", price: 22300, pay: "후불" },
  { network: "KT", short: "후불15GCU", name: "앤텔레콤 K망 15GB+(CU)", price: 24000, pay: "후불" },
  { network: "KT", short: "후불100분15GCU", name: "앤텔레콤 K망 100분/15GB+(CU)", price: 29300, pay: "후불" },
  { network: "KT", short: "후불300분15GCU", name: "앤텔레콤 K망 300분/15GB(CU)", price: 31500, pay: "후불" },
  { network: "KT", short: "후불11G+2GCU", name: "앤텔레콤 K망 11GB+일2GB(CU)", price: 37500, pay: "후불" },
  { network: "KT", short: "후불100GCU", name: "앤텔레콤 K망 100GB+(CU)", price: 43200, pay: "후불" },
  { network: "KT", short: "396", name: "LTE 선불396 10.3GB", price: 39600, pay: "선불" },
  { network: "KT", short: "459", name: "LTE 선불 459 20.3GB", price: 45900, pay: "선불" },
  { network: "KT", short: "웹", name: "선불 LTE 웹", price: 45100, pay: "선불" },
  { network: "KT", short: "톡", name: "선불 LTE 톡", price: 55000, pay: "선불" },
  { network: "KT", short: "라이트", name: "선불 300MB 라이트", price: 33000, pay: "선불" },
  { network: "KT", short: "베이직", name: "LTE 선불 베이직", price: 36000, pay: "선불" },
  { network: "KT", short: "770", name: "LTE 선불선택 770", price: 77000, pay: "선불" },
  { network: "KT", short: "비디오", name: "선불 LTE 비디오", price: 85900, pay: "선불" },
  { network: "KT", short: "실속데이터1", name: "선불 LTE 실속데이터1", price: 21890, pay: "선불" },
  { network: "KT", short: "10G", name: "LTE 선불데이터10G", price: 45000, pay: "선불" },
  { network: "KT", short: "15G", name: "LTE 선불데이터 15G", price: 49500, pay: "선불" },
  { network: "KT", short: "기본1", name: "선불 LTE 기본1", price: 12100, pay: "선불" },
  { network: "KT", short: "기본2", name: "선불 LTE 기본2", price: 15400, pay: "선불" },
  { network: "KT", short: "패드1.6", name: "선불패드 1.6GB", price: 19800, pay: "선불" },
  { network: "KT", short: "패드3.2", name: "선불패드 3.2GB", price: 24750, pay: "선불" },
  { network: "KT", short: "패드6.4", name: "선불패드 6.4GB", price: 33000, pay: "선불" },
  { network: "KT", short: "실속1", name: "선불실속1(QoS)", price: 35000, pay: "선불" },
  { network: "KT", short: "실속2", name: "LTE 선불실속2(QoS)", price: 39000, pay: "선불" },
  { network: "KT", short: "24", name: "선불 LTE 24", price: 26400, pay: "선불" },
  { network: "KT", short: "28", name: "선불 LTE 28", price: 30800, pay: "선불" },
  { network: "KT", short: "42", name: "선불 LTE 42", price: 46200, pay: "선불" },
];

export const plansFor = (network) =>
  network ? PLANS.filter((plan) => plan.network === network) : PLANS;

const normalizePlanName = (name) =>
  String(name ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase()
    .replace(/^앤텔레콤/, "").replace(/^[kl]망/, "");

export const monthlyPlanPrice = (name, network, pay) => {
  const key = normalizePlanName(name);
  if (!key) return null;
  const matchingPlans = plansFor(network).filter(
    (plan) => (!pay || plan.pay === pay) &&
      (normalizePlanName(plan.short) === key || normalizePlanName(plan.name) === key),
  );
  const price = matchingPlans[0]?.price;
  return matchingPlans.every((plan) => plan.price === price) ? price ?? null : null;
};

export const planLabel = (plan) =>
  `${plan.name} · ${plan.price.toLocaleString("ko-KR")}원 · ${plan.pay}`;

export const findPlanByShort = (short, network) =>
  plansFor(network).find((plan) => plan.short === String(short || "").trim()) || null;
