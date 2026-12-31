import { safeStorage } from 'electron';

const PREFIX = 'enc:v1:';

export function isEncryptedSecret(value?: string | null): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptSecret(plain?: string | null): string {
  if (!plain) return '';
  if (isEncryptedSecret(plain)) return plain;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('SECURE_STORAGE_UNAVAILABLE');
  }
  try {
    const encrypted = safeStorage.encryptString(plain);
    return PREFIX + encrypted.toString('base64');
  } catch {
    throw new Error('SECURE_STORAGE_UNAVAILABLE');
  }
}

export function decryptSecret(value?: string | null): string {
  if (!value) return '';
  if (!isEncryptedSecret(value)) return value;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('SECURE_STORAGE_UNAVAILABLE');
  }
  try {
    const raw = Buffer.from(value.slice(PREFIX.length), 'base64');
    return safeStorage.decryptString(raw);
  } catch {
    throw new Error('SECURE_STORAGE_UNAVAILABLE');
  }
}

export function encryptConnectionSecrets<T extends { accessKeySecret?: string }>(connection: T): T {
  return {
    ...connection,
    accessKeySecret: encryptSecret(connection.accessKeySecret || ''),
  };
}

export function decryptConnectionSecrets<T extends { accessKeySecret?: string }>(connection: T): T {
  return {
    ...connection,
    accessKeySecret: decryptSecret(connection.accessKeySecret || ''),
  };
}
