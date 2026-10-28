import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { CreateAddressDto } from './create-address.dto';
import { QueryUsersDto } from './query-users.dto';
import { UpdateProfileDto } from './update-profile.dto';
import { UpdateUserStatusDto } from './update-user-status.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
});

async function validate(
  metatype: unknown,
  value: unknown,
  type: ArgumentMetadata['type'] = 'body',
) {
  return pipe.transform(value, { type, metatype } as ArgumentMetadata);
}

describe('User DTO validation', () => {
  it('strips and rejects protected profile fields', async () => {
    await expect(
      validate(UpdateProfileDto, {
        fullName: 'Ok',
        passwordHash: 'secret',
        roles: ['ADMIN'],
        status: 'BANNED',
        id: 'nope',
      }),
    ).rejects.toBeDefined();

    const ok = await validate(UpdateProfileDto, { fullName: 'Ok' });
    expect(ok).toEqual({ fullName: 'Ok' });
    expect(ok).not.toHaveProperty('passwordHash');
  });

  it('normalizes email to lowercase trimmed form', async () => {
    const ok = await validate(UpdateProfileDto, {
      email: '  User@Example.COM ',
    });
    expect(ok).toEqual({ email: 'user@example.com' });
  });

  it('rejects invalid email and short phone', async () => {
    await expect(
      validate(UpdateProfileDto, { email: 'not-an-email' }),
    ).rejects.toBeDefined();
    await expect(
      validate(UpdateProfileDto, { phone: '12' }),
    ).rejects.toBeDefined();
  });

  it('rejects invalid status values', async () => {
    await expect(
      validate(UpdateUserStatusDto, { status: 'DELETED' }),
    ).rejects.toBeDefined();
    await expect(
      validate(UpdateUserStatusDto, { status: 'ACTIVE' }),
    ).resolves.toEqual({ status: 'ACTIVE' });
  });

  it('validates pagination, sort whitelist, and filters', async () => {
    const ok = await validate(
      QueryUsersDto,
      {
        page: '2',
        limit: '10',
        sortBy: 'email',
        sortOrder: 'asc',
        status: 'ACTIVE',
      },
      'query',
    );
    expect(ok).toMatchObject({
      page: 2,
      limit: 10,
      sortBy: 'email',
      sortOrder: 'asc',
      status: 'ACTIVE',
    });

    await expect(
      validate(QueryUsersDto, { page: '0' }, 'query'),
    ).rejects.toBeDefined();
    await expect(
      validate(QueryUsersDto, { sortBy: 'passwordHash' }, 'query'),
    ).rejects.toBeDefined();
    await expect(
      validate(QueryUsersDto, { limit: '500' }, 'query'),
    ).rejects.toBeDefined();
  });

  it('requires address fields and rejects extra keys', async () => {
    await expect(validate(CreateAddressDto, {})).rejects.toBeDefined();
    await expect(
      validate(CreateAddressDto, {
        receiverName: 'A',
        phone: '0901234567',
        line1: '123 Street',
        userId: 'should-not-be-set',
      }),
    ).rejects.toBeDefined();

    const ok = await validate(CreateAddressDto, {
      receiverName: 'A Customer',
      phone: '0901234567',
      line1: '123 Street',
      isDefault: true,
    });
    expect(ok.isDefault).toBe(true);
  });
});
