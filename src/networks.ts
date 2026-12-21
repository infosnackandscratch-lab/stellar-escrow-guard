import { Networks } from "@stellar/stellar-sdk";

export interface NetworkConfig {
  name: "testnet" | "mainnet";
  passphrase: string;
  horizonUrl: string;
  explorerBase: string;
  friendbotUrl?: string;
}

export const TESTNET: NetworkConfig = {
  name: "testnet",
  passphrase: Networks.TESTNET,
  horizonUrl: "https://horizon-testnet.stellar.org",
  explorerBase: "https://stellar.expert/explorer/testnet",
  friendbotUrl: "https://friendbot.stellar.org",
};

export const MAINNET: NetworkConfig = {
  name: "mainnet",
  passphrase: Networks.PUBLIC,
  horizonUrl: "https://horizon.stellar.org",
  explorerBase: "https://stellar.expert/explorer/public",
};

export function txUrl(net: NetworkConfig, hash: string): string {
  return `${net.explorerBase}/tx/${hash}`;
}

export function accountUrl(net: NetworkConfig, id: string): string {
  return `${net.explorerBase}/account/${id}`;
}
