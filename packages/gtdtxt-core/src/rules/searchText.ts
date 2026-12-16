// SPDX-License-Identifier: BSD-3-Clause
export function foldSearchText(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ς/gu, 'σ');
}

export function searchTerms(query: string) {
  return foldSearchText(query).trim().split(/\s+/u).filter(Boolean);
}
