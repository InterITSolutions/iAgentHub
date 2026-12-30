import 'reflect-metadata';
import { createPrivateKey, webcrypto, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, id_ce_nameConstraints, NameConstraints } from '@peculiar/asn1-x509';
import * as x509 from '@peculiar/x509';
import type { WebConfig } from './types';

const DAY = 24 * 60 * 60_000;
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const crypto = webcrypto as unknown as Crypto;
x509.cryptoProvider.set(crypto);

export const tlsDir = (userData: string) => path.join(userData, 'web-tls');
/** The one people add on their devices. Not secret. */
export const caFile = (userData: string) => path.join(tlsDir(userData), 'iagenthub-ca.crt');
/** Secret: with it somebody could pretend to be this iAgentHub. */
export const tlsKeys = (userData: string) => ['ca.key', 'server.key'].map((f) => path.join(tlsDir(userData), f));

const pem = async (key: CryptoKey) => x509.PemConverter.encode(await crypto.subtle.exportKey('pkcs8', key), 'PRIVATE KEY');
const serial = () => '01' + Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString('hex');

/** Right for this name, for now, and the key belongs to it. */
export function checkPair(cert: string, key: string, host: string, now = Date.now()) {
  let c: X509Certificate;
  try {
    c = new X509Certificate(cert);
  } catch {
    throw new Error('That is not a certificate (PEM).');
  }
  if (!c.checkHost(host)) throw new Error(`The certificate is not for ${host}.`);
  if (now > Date.parse(c.validTo)) throw new Error(`The certificate ended on ${c.validTo}.`);
  if (now < Date.parse(c.validFrom)) throw new Error(`The certificate counts only from ${c.validFrom}. Is the clock of this computer right?`);
  let k;
  try {
    k = createPrivateKey(key);
  } catch {
    throw new Error('That is not a private key without a password (PEM).');
  }
  if (!c.checkPrivateKey(k)) throw new Error('The key does not belong to the certificate.');
  return c;
}

function put(file: string, text: string, mode: number) {
  const tmp = `${file}.${process.pid}.tmp`;
  // One left by a crash can have this same name, for example after a restart of a container.
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
  fs.renameSync(tmp, file);
}

/**
 * iAgentHub's own certificate for one name, for a network without a certificate of its own. The one that people trust
 * on their devices is limited to this name, so it can never stand for another site. The one of the server is made anew
 * a month before it ends; the devices do not notice.
 */
export async function ownCertificate(userData: string, host: string, now = Date.now()): Promise<void> {
  const dir = tlsDir(userData);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (n: string) => path.join(dir, n);
  const read = (n: string) => fs.readFileSync(file(n), 'utf8');
  let ca: x509.X509Certificate | undefined;
  let caKey: CryptoKey | undefined;
  try {
    const text = read('iagenthub-ca.crt');
    const c = new X509Certificate(text);
    if (c.subject.includes(`iAgentHub ${host}`) && c.checkPrivateKey(createPrivateKey(read('ca.key'))) && Date.parse(c.validTo) - now > 400 * DAY) {
      ca = new x509.X509Certificate(text);
      caKey = await crypto.subtle.importKey('pkcs8', x509.PemConverter.decode(read('ca.key'))[0], ALG, false, ['sign']);
    }
  } catch {
    /* none yet, or damaged: a new one, which the devices have to trust again */
  }
  if (ca) {
    try {
      const c = checkPair(read('server.crt'), read('server.key'), host, now);
      if (c.checkIssued(new X509Certificate(ca.toString('pem'))) && Date.parse(c.validTo) - now > 30 * DAY) return;
    } catch {
      /* made below */
    }
  }
  if (!ca || !caKey) {
    const keys = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
    const none = (all: string) => new GeneralSubtree({ base: new GeneralName({ iPAddress: all }) });
    const only = new NameConstraints({
      permittedSubtrees: new GeneralSubtrees([new GeneralSubtree({ base: new GeneralName({ dNSName: host }) })]),
      excludedSubtrees: new GeneralSubtrees([none('0.0.0.0/0'), none('::/0')]),
    });
    ca = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: serial(), name: `CN=iAgentHub ${host}`, notBefore: new Date(now - DAY), notAfter: new Date(now + 3650 * DAY), signingAlgorithm: ALG, keys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
        new x509.Extension(id_ce_nameConstraints, true, AsnConvert.serialize(only)),
      ],
    });
    caKey = keys.privateKey;
    put(file('ca.key'), await pem(keys.privateKey), 0o600);
    put(file('iagenthub-ca.crt'), ca.toString('pem') + '\n', 0o644);
  }
  const keys = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: serial(), subject: `CN=${host}`, issuer: ca.subject, notBefore: new Date(now - DAY), notAfter: new Date(now + 396 * DAY),
    signingAlgorithm: ALG, publicKey: keys.publicKey, signingKey: caKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: host }]),
      await x509.AuthorityKeyIdentifierExtension.create(ca.publicKey),
    ],
  });
  put(file('server.key'), await pem(keys.privateKey), 0o600);
  put(file('server.crt'), leaf.toString('pem') + '\n', 0o644);
}

export const fingerprint = (userData: string) => new X509Certificate(fs.readFileSync(caFile(userData))).fingerprint256;

/** The certificate as it is on the disk now. */
export function loadTls(userData: string, config: WebConfig): { cert: string; key: string; ca?: string } {
  const own = config.tls === 'own';
  const at = own ? { cert: path.join(tlsDir(userData), 'server.crt'), key: tlsKeys(userData)[1] } : (config.tls as { cert: string; key: string });
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch (e) {
      throw new Error(`${f} can not be read (${(e as NodeJS.ErrnoException).code}). iAgentHub needs it readable by this user.`);
    }
  };
  const cert = read(at.cert);
  const key = read(at.key);
  checkPair(cert, key, new URL(config.origin).hostname);
  return { cert, key, ...(own ? { ca: read(caFile(userData)) } : {}) };
}
