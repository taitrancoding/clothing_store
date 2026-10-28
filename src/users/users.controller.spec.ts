import { Test, TestingModule } from '@nestjs/testing';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const ACTOR = {
  id: '11111111-1111-4111-8111-111111111111',
  roles: ['USER'],
};

describe('UsersController', () => {
  let controller: UsersController;
  const usersService = {
    getProfile: jest.fn(),
    updateProfile: jest.fn(),
    listUsers: jest.fn(),
    updateStatus: jest.fn(),
    listAddresses: jest.fn(),
    getAddress: jest.fn(),
    createAddress: jest.fn(),
    updateAddress: jest.fn(),
    deleteAddress: jest.fn(),
    setDefaultAddress: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: usersService }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(UsersController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('getMe uses the actor id', async () => {
    usersService.getProfile.mockResolvedValue({ id: ACTOR.id });
    await controller.getMe(ACTOR as any);
    expect(usersService.getProfile).toHaveBeenCalledWith(ACTOR, ACTOR.id);
  });

  it('listUsers forwards query to the service', async () => {
    const query = { page: 1, limit: 20 };
    await controller.listUsers(ACTOR as any, query as any);
    expect(usersService.listUsers).toHaveBeenCalledWith(ACTOR, query);
  });

  it('updateUserStatus forwards status', async () => {
    await controller.updateUserStatus(ACTOR as any, ACTOR.id, {
      status: 'BANNED',
    } as any);
    expect(usersService.updateStatus).toHaveBeenCalledWith(
      ACTOR,
      ACTOR.id,
      'BANNED',
    );
  });

  it('address routes bind to the actor', async () => {
    const dto = { receiverName: 'A', phone: '0901234567', line1: 'Street 1' };
    await controller.createMyAddress(ACTOR as any, dto as any);
    expect(usersService.createAddress).toHaveBeenCalledWith(
      ACTOR,
      ACTOR.id,
      dto,
    );

    await controller.setMyDefaultAddress(ACTOR as any, 'addr-1');
    expect(usersService.setDefaultAddress).toHaveBeenCalledWith(
      ACTOR,
      ACTOR.id,
      'addr-1',
    );
  });

  it('staff address routes use the target user id', async () => {
    const staff = { id: ACTOR.id, roles: ['ADMIN'] };
    const targetId = '22222222-2222-4222-8222-222222222222';
    const addressId = '33333333-3333-4333-8333-333333333333';
    const dto = { receiverName: 'B', phone: '0901234568', line1: 'Street 2' };

    await controller.listUserAddresses(staff as any, targetId);
    expect(usersService.listAddresses).toHaveBeenCalledWith(staff, targetId);

    await controller.createUserAddress(staff as any, targetId, dto as any);
    expect(usersService.createAddress).toHaveBeenCalledWith(
      staff,
      targetId,
      dto,
    );

    await controller.getUserAddress(staff as any, targetId, addressId);
    expect(usersService.getAddress).toHaveBeenCalledWith(
      staff,
      targetId,
      addressId,
    );

    await controller.setUserDefaultAddress(staff as any, targetId, addressId);
    expect(usersService.setDefaultAddress).toHaveBeenCalledWith(
      staff,
      targetId,
      addressId,
    );
  });
});
