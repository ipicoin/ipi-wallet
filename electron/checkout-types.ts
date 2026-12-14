// Native ipi.checkout.v1.MsgExecuteCheckoutV2 field names. Keep the uint64
// counter decimal so IPC and the renderer never round it through a JS number.
export type CheckoutItem = {
  product_id: string;
  tag_uid: string;
  quantity: 1;
  unit_price: string;
  line_total: string;
  expected_owner: string;
};

export type CheckoutRequest = {
  buyer: string;
  merchant_address: string;
  merchant_id: string;
  terminal_id: string;
  terminal_key_id: string;
  chain_id: string;
  checkout_id: string;
  request_id: string;
  request_hash: string;
  created_at_ms: number;
  expires_at_ms: number;
  denomination: string;
  total_amount: string;
  products: CheckoutItem[];
  nonce: string;
  ipi_card_commitment: string;
  card_verification_config_id: string;
  card_proof_identity: string;
  card_read_counter: string;
  terminal_signature: string;
};

// Receipt verification needs the committed terms even after the signing window closes.
export type CheckoutEvidence = Omit<CheckoutRequest, "terminal_signature">;
