// SPDX-License-Identifier: MIT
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
