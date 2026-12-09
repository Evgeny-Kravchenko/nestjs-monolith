import { User } from './user.entity';

export type UserCredentials = Pick<User, 'id' | 'status' | 'passwordHash'>;

export type UserStatusView = Pick<User, 'id' | 'status'>;
