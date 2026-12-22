// SPDX-License-Identifier: MIT
// ARCHIVED. DO NOT DEPLOY. Not audited, has known problems, does not belong to the current Abium network.
// В АРХИВЕ. НЕ ИСПОЛЬЗОВАТЬ. Аудита не было, есть известные проблемы, к текущей сети Abium отношения не имеет.
// See archive/contracts/README.md
pragma solidity ^0.8.24;

import {VestingWallet} from "@openzeppelin/contracts/finance/VestingWallet.sol";
import {VestingWalletCliff} from "@openzeppelin/contracts/finance/VestingWalletCliff.sol";

/// @title AbiumVesting — доля команды (15% эмиссии): линейная разблокировка 4 года, первый год — без выплат
/// @notice Любой может вызвать release() — разблокированные ABM уходят получателю. Досрочно забрать нельзя.
contract AbiumVesting is VestingWalletCliff {
    constructor(address beneficiary, uint64 start, uint64 durationSeconds, uint64 cliffSeconds)
        VestingWallet(beneficiary, start, durationSeconds)
        VestingWalletCliff(cliffSeconds)
    {}
}
