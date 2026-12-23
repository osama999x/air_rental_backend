import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PushDevice } from '../../database/entities';

@Injectable()
export class DevicesService {
  constructor(@InjectRepository(PushDevice) private readonly devices: Repository<PushDevice>) {}

  async register(userId: string, token: string, platform: string) {
    const value = String(token || '').trim();
    const kind = String(platform || '').trim().toUpperCase();
    if (!value || value.length > 4096) throw new BadRequestException('A device token is required');
    if (kind !== 'ANDROID' && kind !== 'IOS' && kind !== 'WEB') {
      throw new BadRequestException('Platform must be ANDROID, IOS, or WEB');
    }
    const existing = await this.devices.findOne({ where: { token: value } });
    if (existing) {
      existing.userId = userId;
      existing.platform = kind;
      const saved = await this.devices.save(existing);
      return { id: saved.id, platform: saved.platform };
    }
    try {
      const saved = await this.devices.save(this.devices.create({ token: value, userId, platform: kind }));
      return { id: saved.id, platform: saved.platform };
    } catch (error) {
      if (error?.code !== '23505') throw error;
      const raced = await this.devices.findOne({ where: { token: value } });
      if (!raced) throw error;
      raced.userId = userId;
      raced.platform = kind;
      const saved = await this.devices.save(raced);
      return { id: saved.id, platform: saved.platform };
    }
  }

  async remove(userId: string, token: string) {
    const value = decodeURIComponent(String(token || '')).trim();
    if (!value) throw new BadRequestException('A device token is required');
    await this.devices.delete({ token: value, userId });
    return { deleted: true };
  }
}
