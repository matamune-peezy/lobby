// The block controls every byte of the request. Review and verify the same snapshot
// we pass to the extension, including the schema that determines which values it signs.
import { getTypesForEIP712Domain, hashTypedData, recoverAddress, type Hex, type TypedDataDomain } from 'viem';
import { Refusal } from './WalletVisit';

type Field = { name: string; type: string };
type Schema = Record<string, Field[]>;

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Refusal('Invalid EIP-712 typed data.');
}

function record(value: unknown): asserts value is Record<string, unknown> {
  requireValid(value && typeof value === 'object' && !Array.isArray(value));
}

function identifier(name: unknown): asserts name is string {
  requireValid(typeof name === 'string' && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) && !(name in Object.prototype));
}

function schema(input: unknown, domain: TypedDataDomain): Schema {
  record(input);
  const types: Schema = { EIP712Domain: getTypesForEIP712Domain({ domain }) };
  requireValid(Object.keys(input).length <= 64);
  for (const [key, fields] of Object.entries(input)) {
    identifier(key);
    requireValid(Array.isArray(fields));
    const names = new Set<string>();
    const list = fields.map(field => {
      record(field);
      const { name, type } = field;
      identifier(name);
      requireValid(Object.keys(field).length === 2 && !names.has(name) && typeof type === 'string' &&
        /^[a-zA-Z_$][a-zA-Z0-9_$]*(?:\[(?:[1-9][0-9]*)?\]){0,16}$/.test(type));
      names.add(name);
      return { name, type };
    });
    // A supplied domain schema must actually bind the chain and every other displayed field.
    if (key === 'EIP712Domain') requireValid(JSON.stringify(list) === JSON.stringify(types.EIP712Domain));
    else types[key] = list;
  }
  return types;
}

// Reject silent coercions, missing values and unsigned extra fields before viem
// checks the Solidity types, addresses and encodings and computes the digest.
function checkValue(types: Schema, type: string, value: unknown, depth = 0): void {
  requireValid(depth <= 16);
  if (type.endsWith(']')) {
    const index = type.lastIndexOf('['), length = type.slice(index + 1, -1);
    requireValid(Array.isArray(value) && (!length || value.length === Number(length)));
    for (const item of value) checkValue(types, type.slice(0, index), item, depth + 1);
  } else if (Object.hasOwn(types, type)) {
    record(value);
    const fields = types[type];
    requireValid(Object.keys(value).length === fields.length);
    for (const field of fields) {
      requireValid(Object.hasOwn(value, field.name));
      checkValue(types, field.type, value[field.name], depth + 1);
    }
  } else if (type === 'bool') {
    requireValid(typeof value === 'boolean');
  } else if (type === 'string') {
    requireValid(typeof value === 'string' && !/\p{Cs}/u.test(value));
  } else if (type === 'address' || type.startsWith('bytes')) {
    requireValid(typeof value === 'string' && /^0x(?:[a-fA-F0-9]{2})*$/.test(value));
  } else {
    const integer = /^(u?)int(\d{1,3})$/.exec(type);
    requireValid(integer && Number(integer[2]) <= 256);
    requireValid(Number.isSafeInteger(value) || (typeof value === 'string' && /^-?(0|[1-9]\d{0,77})$/.test(value)));
    const n = BigInt(value as string | number);
    const max = 1n << BigInt(Number(integer[2]) - (integer[1] ? 0 : 1));
    requireValid(n >= (integer[1] ? 0n : -max) && n < max);
  }
}

export function prepareTypedData(data: string, chainId: number) {
  try {
    requireValid(new TextEncoder().encode(data).length <= 16384);
    const input: unknown = JSON.parse(data);
    record(input);
    const { domain, primaryType, message } = input;
    record(domain);
    requireValid(Object.keys(input).length === 4 && domain.chainId === chainId);
    const types = schema(input.types, domain);
    identifier(primaryType);
    requireValid(primaryType !== 'EIP712Domain' && Object.hasOwn(types, primaryType));
    record(message);
    checkValue(types, 'EIP712Domain', domain);
    checkValue(types, primaryType, message);
    const typed = { domain, types, primaryType, message };
    return { json: JSON.stringify(typed), hash: hashTypedData(typed) };
  } catch {
    throw new Refusal('Invalid EIP-712 typed data.');
  }
}

export async function verifySignature(hash: Hex, signature: unknown, from: string) {
  if (typeof signature === 'string' && /^0x[0-9a-fA-F]{130}$/.test(signature)) {
    const signer = await recoverAddress({ hash, signature: signature as Hex }).catch(() => null);
    if (signer?.toLowerCase() === from) return signature;
  }
  throw new Refusal('Could not verify the wallet signature.');
}
