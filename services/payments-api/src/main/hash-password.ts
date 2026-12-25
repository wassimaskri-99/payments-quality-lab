// npm run password:hash: reads a password on stdin and writes its hash, for ADMIN_ACCOUNTS. Never as an argument: the
// arguments of a process are visible to every user of the machine.
import { text } from 'node:stream/consumers';
import { Password } from '../domain/account/value-objects.js';
import { ScryptPasswordHasher } from '../infrastructure/security/scrypt-password-hasher.js';

void text(process.stdin)
  .then(typed => new ScryptPasswordHasher().hash(Password.choose(typed.replace(/\r?\n$/, ''))))
  .then(
    hash => console.log(hash),
    (error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
