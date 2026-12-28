import { IPI_NETWORK_NAME } from "../electron/ipi-network";
import "./contacts.css";
import type { Asset, CardBook, Contact, NewContact } from "../electron/wallet-types";

export const networks = { ipi: IPI_NETWORK_NAME, ethereum: "Ethereum Mainnet", bitcoin: "Bitcoin Mainnet" };
export const limit = 200;
export type OpenSend = (asset: Asset, recipient: string, amount?: string) => void;

export type Book = {
  rows: Contact[];
  save(item: NewContact): Promise<Contact[]>;
  remove(id: string): Promise<Contact[]>;
  lock?: () => void;
};

export function cardBook(owner: string, { session, rows }: CardBook, lock: () => void): Book {
  const card = window.ipiDesktop.cardContacts;
  const update = (snapshot: CardBook): Contact[] => {
    session = snapshot.session;
    return snapshot.rows;
  };
  return {
    rows, lock,
    async save(item) { return update(await card.save(owner, session, item)); },
    async remove(id) { return update(await card.remove(owner, session, id)); },
  };
}

export function paymentError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "") : "Operation unavailable. Please try again.";
}
