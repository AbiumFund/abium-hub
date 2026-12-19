import { defineConfig, configVariable } from 'hardhat/config';
import hardhatEthers from '@nomicfoundation/hardhat-ethers';
import hardhatNodeTestRunner from '@nomicfoundation/hardhat-node-test-runner';
import hardhatKeystore from '@nomicfoundation/hardhat-keystore';

// Ключи и RPC не хранятся в репозитории: `npx hardhat keystore set DEPLOYER_PRIVATE_KEY` и т.п.
export default defineConfig({
  plugins: [hardhatEthers, hardhatNodeTestRunner, hardhatKeystore],
  solidity: {
    version: '0.8.28',
    settings: { optimizer: { enabled: true, runs: 500 }, evmVersion: 'cancun' },
  },
  networks: {
    baseSepolia: { type: 'http', chainType: 'op', url: configVariable('BASE_SEPOLIA_RPC_URL'), accounts: [configVariable('DEPLOYER_PRIVATE_KEY')] },
    sepolia: { type: 'http', url: configVariable('SEPOLIA_RPC_URL'), accounts: [configVariable('DEPLOYER_PRIVATE_KEY')] },
    base: { type: 'http', chainType: 'op', url: configVariable('BASE_RPC_URL'), accounts: [configVariable('DEPLOYER_PRIVATE_KEY')] },
  },
});
