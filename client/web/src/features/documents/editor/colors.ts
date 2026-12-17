const documentColorShades = [100, 300, 500, 700, 900] as const

const documentColorRows = [
  {
    name: "red",
    values: [
      "oklch(93.6% 0.032 17.717)",
      "oklch(80.8% 0.114 19.571)",
      "oklch(63.7% 0.237 25.331)",
      "oklch(50.5% 0.213 27.518)",
      "oklch(39.6% 0.141 25.723)",
    ],
  },
  {
    name: "amber",
    values: [
      "oklch(96.2% 0.059 95.617)",
      "oklch(87.9% 0.169 91.605)",
      "oklch(76.9% 0.188 70.08)",
      "oklch(55.5% 0.163 48.998)",
      "oklch(41.4% 0.112 45.904)",
    ],
  },
  {
    name: "lime",
    values: [
      "oklch(96.7% 0.067 122.328)",
      "oklch(89.7% 0.196 126.665)",
      "oklch(76.8% 0.233 130.85)",
      "oklch(53.2% 0.157 131.589)",
      "oklch(40.5% 0.101 131.063)",
    ],
  },
  {
    name: "emerald",
    values: [
      "oklch(95% 0.052 163.051)",
      "oklch(84.5% 0.143 164.978)",
      "oklch(69.6% 0.17 162.48)",
      "oklch(50.8% 0.118 165.612)",
      "oklch(37.8% 0.077 168.94)",
    ],
  },
  {
    name: "cyan",
    values: [
      "oklch(95.6% 0.045 203.388)",
      "oklch(86.5% 0.127 207.078)",
      "oklch(71.5% 0.143 215.221)",
      "oklch(52% 0.105 223.128)",
      "oklch(39.8% 0.07 227.392)",
    ],
  },
  {
    name: "blue",
    values: [
      "oklch(93.2% 0.032 255.585)",
      "oklch(80.9% 0.105 251.813)",
      "oklch(62.3% 0.214 259.815)",
      "oklch(48.8% 0.243 264.376)",
      "oklch(37.9% 0.146 265.522)",
    ],
  },
  {
    name: "violet",
    values: [
      "oklch(94.3% 0.029 294.588)",
      "oklch(81.1% 0.111 293.571)",
      "oklch(60.6% 0.25 292.717)",
      "oklch(49.1% 0.27 292.581)",
      "oklch(38% 0.189 293.745)",
    ],
  },
  {
    name: "fuchsia",
    values: [
      "oklch(95.2% 0.037 318.852)",
      "oklch(83.3% 0.145 321.434)",
      "oklch(66.7% 0.295 322.15)",
      "oklch(51.8% 0.253 323.949)",
      "oklch(40.1% 0.17 325.612)",
    ],
  },
  {
    name: "olive",
    values: [
      "oklch(96.6% 0.005 106.5)",
      "oklch(88% 0.011 106.6)",
      "oklch(58% 0.031 107.3)",
      "oklch(39.4% 0.023 107.4)",
      "oklch(22.8% 0.013 107.4)",
    ],
  },
  {
    name: "gray",
    values: [
      "oklch(96.7% 0.003 264.542)",
      "oklch(87.2% 0.01 258.338)",
      "oklch(55.1% 0.027 264.364)",
      "oklch(37.3% 0.034 259.733)",
      "oklch(21% 0.034 264.665)",
    ],
  },
] as const

export const documentColors = documentColorShades.flatMap((shade, shadeIndex) =>
  documentColorRows.map((row) => ({
    label: `${row.name} ${shade}`,
    value: row.values[shadeIndex],
  }))
)
