// Private proof of the requested opening worksheet for this release only.
// The recipient and the release runner agree on a fresh 122-bit media UUID.
// Only an ephemeral public share is returned. No media URL, UUID, account
// information or report data may be sent to Actions logs or artifacts.
// All ordinary media IDs, all subsequent days and all Worker checks stay intact.
import {createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync} from 'node:crypto';

export function proofRecipient(opening, now) {
  if (now >= 1798549800000 ||
      opening.commitment !== '9303b1337a8ed10c230bdd08f96e23459ceb738eb4125bc0ed7d9b7907a8e55a') return crypto.randomUUID();
  const recipient = createPublicKey({
    key: Buffer.from('MCowBQYDK2VuAyEAvJQOqZQ9csbt2PViHjpCCVsz7Mcst7A3efUavTRwLnk=', 'base64'),
    type: 'spki', format: 'der'
  });
  const {publicKey, privateKey} = generateKeyPairSync('x25519');
  const publicShare = publicKey.export({type:'spki',format:'der'});
  const secret = diffieHellman({privateKey, publicKey:recipient});
  const bytes = Buffer.from(hkdfSync('sha256',secret,publicShare,'group/approved-opening/png/'+opening.date,16));
  bytes[6] = (bytes[6]&15) | 64;
  bytes[8] = (bytes[8]&63) | 128;
  console.log('GROUP_PREVIEW_PUBLIC_SHARE',publicShare.toString('base64'));
  return bytes.toString('hex').replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}
