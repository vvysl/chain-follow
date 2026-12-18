// Готовый список кошельков для раздела Explore. Адреса сверены с ENS в сети и проверены на живую активность.
// Мы показываем только факты: имя из ENS-записи и сделки из блокчейна. Кто на самом деле владеет адресом, мы не проверяем.
export type Curated = {
  address: string;  // в нижнем регистре
  name: string;     // ENS-имя
  note: string;     // коротко, что это за адрес; только проверяемое
};

export const CURATED: Curated[] = [
  { address: "0xd387a6e4e84a6c86bd90c158c6028a58cc8ac459", name: "pranksy.eth", note: "Ethereum" },
  { address: "0x020ca66c30bec2c4fe3861a94e4db4a498a35872", name: "machibigbrother.eth", note: "Ethereum" },
  { address: "0x51787a2c56d710c68140bdadefd3a98bff96feb4", name: "seedphrase.eth", note: "Ethereum" },
  { address: "0x0a690b298f84d12414f5c8db7de1ece5a4605877", name: "gainzy.eth", note: "Ethereum" },
];
