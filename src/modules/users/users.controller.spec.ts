import { HttpException } from '@nestjs/common';

import { User } from './user.entity';
import { UserStatus } from './user-status.enum';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('UsersController', () => {
  const userId = '7d3f6c2a-1b4e-4f5a-9c8d-0e1f2a3b4c5d';

  let users: { findById: jest.Mock };
  let controller: UsersController;

  beforeEach(() => {
    users = { findById: jest.fn() };
    controller = new UsersController(users as unknown as UsersService);
  });

  describe('me', () => {
    it('should return exactly the id, email and status of the current user', async () => {
      users.findById.mockResolvedValue({
        id: userId,
        email: 'user@example.com',
        status: UserStatus.Active,
        passwordHash: 'must-not-leak',
        createdAt: new Date(),
      } as User);

      const response = await controller.me(userId);

      expect(users.findById).toHaveBeenCalledWith(userId);
      expect({ ...response }).toStrictEqual({
        id: userId,
        email: 'user@example.com',
        status: UserStatus.Active,
      });
    });

    it('should answer 401 invalid_session when the user disappeared after the access check', async () => {
      users.findById.mockResolvedValue(null);

      const error = await controller.me(userId).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(401);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'invalid_session',
      });
    });
  });
});
