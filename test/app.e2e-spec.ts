import './helpers/entorno';
import { Test } from '@nestjs/testing';
import { AppModule } from './../src/app.module';

// Requiere una base de datos (docker compose up -d) y un archivo .env.
describe('AppModule (e2e)', () => {
  it('compila el módulo principal', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  });
});
