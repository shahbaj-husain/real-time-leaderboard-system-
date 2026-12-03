import crypto from 'crypto';
import { User, HttpError } from '../types';
import { hashPassword, verifyPassword } from '../auth/password';

export class UserService {
  private usersById = new Map<string, User>();
  private idByUsernameLower = new Map<string, string>();

  constructor(existing: User[] = []) {
    for (const user of existing) this.index(user);
  }

  private index(user: User): void {
    this.usersById.set(user.id, user);
    this.idByUsernameLower.set(user.username.toLowerCase(), user.id);
  }

  register(username: string, password: string): User {
    const trimmed = username.trim();
    if (trimmed.length < 3 || trimmed.length > 24) {
      throw new HttpError(400, 'Username must be 3-24 characters');
    }
    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      throw new HttpError(400, 'Username may only contain letters, numbers, and underscores');
    }
    if (password.length < 4) {
      throw new HttpError(400, 'Password must be at least 4 characters');
    }
    if (this.idByUsernameLower.has(trimmed.toLowerCase())) {
      throw new HttpError(409, 'That username is already taken');
    }
    const user: User = {
      id: crypto.randomUUID(),
      username: trimmed,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.index(user);
    return user;
  }

  login(username: string, password: string): User {
    const id = this.idByUsernameLower.get(username.trim().toLowerCase());
    const user = id ? this.usersById.get(id) : undefined;
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new HttpError(401, 'Invalid username or password');
    }
    return user;
  }

  getById(id: string): User | undefined {
    return this.usersById.get(id);
  }

  all(): User[] {
    return Array.from(this.usersById.values());
  }
}
