import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ConnectionPersistence, CredentialCipher } from './connection-repository'

interface SafeCredentialStorage {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(plaintext: string): Buffer
  decryptString(ciphertext: Buffer): string
}

export function createCredentialCipher(storage: SafeCredentialStorage): CredentialCipher {
  const available = () => {
    if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('SECURE_STORAGE_UNAVAILABLE')
    }
  }
  return {
    seal(plaintext) {
      try {
        available()
        const encrypted = storage.encryptString(plaintext)
        if (!encrypted.length) throw new Error()
        return 'safe:v1:' + encrypted.toString('base64')
      } catch { throw new Error('SECURE_STORAGE_UNAVAILABLE') }
    },
    open(ciphertext) {
      try {
        available()
        if (!ciphertext.startsWith('safe:v1:')) throw new Error()
        const encoded = ciphertext.slice(8)
        const buffer = Buffer.from(encoded, 'base64')
        if (!buffer.length || buffer.toString('base64') !== encoded) throw new Error()
        return storage.decryptString(buffer)
      } catch { throw new Error('SECURE_STORAGE_UNAVAILABLE') }
    },
  }
}

export function createConnectionPersistence(directory: string): ConnectionPersistence {
  const filename = path.join(directory, 'workbench-connections.json')
  return {
    read() {
      try {
        if (fs.statSync(filename).size > 4 * 1024 * 1024) throw new Error('CONNECTION_STORE_UNAVAILABLE')
        return fs.readFileSync(filename, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new Error('CONNECTION_STORE_UNAVAILABLE')
      }
    },
    write(content) {
      const temporary = filename + '.' + randomUUID() + '.tmp'
      try {
        fs.mkdirSync(directory, { recursive: true })
        const descriptor = fs.openSync(temporary, 'wx', 0o600)
        try {
          fs.writeFileSync(descriptor, content, 'utf8')
          fs.fsyncSync(descriptor)
        } finally { fs.closeSync(descriptor) }
        fs.renameSync(temporary, filename)
      } catch { throw new Error('CONNECTION_STORE_WRITE_FAILED') }
      finally {
        try { fs.unlinkSync(temporary) } catch {}
      }
    },
    backup(content, suffix = '.v1.backup.json') {
      const destination = filename + suffix
      let created = false
      try {
        fs.mkdirSync(directory, { recursive: true })
        try {
          const descriptor = fs.openSync(destination, 'wx', 0o600)
          created = true
          try {
            fs.writeFileSync(descriptor, content, 'utf8')
            fs.fsyncSync(descriptor)
          } finally { fs.closeSync(descriptor) }
        } catch (error) {
          if (!created && (error as NodeJS.ErrnoException).code === 'EEXIST' && fs.readFileSync(destination, 'utf8') === content) return
          throw error
        }
      } catch {
        if (created) { try { fs.unlinkSync(destination) } catch {} }
        throw new Error('CONNECTION_STORE_WRITE_FAILED')
      }
    },
  }
}
