// The users from the command line of the container (#104): for the first administrator, and for
// an administrator who can no longer enter.
//   node server/users-cli.js add <name> [admin|editor|viewer]
//   node server/users-cli.js reset <name>
//   node server/users-cli.js list

import { resolve } from 'node:path';
import { ArchiveError } from './archive.js';
import { cleanUserName, Users } from './users.js';

const USAGE = `Usage:
  users-cli.js add <name> [admin|editor|viewer]   a new user (admin without a role)
  users-cli.js reset <name>                       a new password and a new code
  users-cli.js list`;

const MESSAGES: Record<string, string> = {
  'invalid-user-name': 'The name has letters, digits and . _ - @, at most 64.',
  'invalid-role': 'The role is admin, editor or viewer.',
  'user-exists': 'There is already a user with this name.',
  'not-found': 'There is no user with this name.',
};

export async function run(args: string[], users: Users, print: (line: string) => void) {
  const [command, name, role, ...rest] = args;
  const give = (user: string, password: string) => {
    print(`User: ${user}`);
    print(`Password: ${password}`);
    print('It is shown only now and lasts 7 days: the user changes it at the first access.');
  };
  try {
    if (command === 'list' && !name) {
      for (const user of await users.list()) {
        print(`${user.name}\t${user.role}${user.disabled ? '\tdisabled' : ''}`);
      }
      return 0;
    }
    if (command === 'add' && name && rest.length === 0) {
      const { user, password } = await users.add(name, role ?? 'admin');
      give(`${user.name} (${user.role})`, password);
      return 0;
    }
    if (command === 'reset' && name && !role) {
      const found = await users.byName(cleanUserName(name));
      if (!found) throw new ArchiveError(404, 'not-found');
      const { user, password } = await users.reset(found.id);
      give(user.name, password);
      return 0;
    }
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    print(MESSAGES[error.code] ?? error.code);
    return 1;
  }
  print(USAGE);
  return 2;
}

if (process.argv[1]?.endsWith('users-cli.js')) {
  const users = new Users(resolve(process.env.NCV_DATA_DIR ?? 'data'));
  process.exitCode = await run(process.argv.slice(2), users, (line) => console.log(line));
}
