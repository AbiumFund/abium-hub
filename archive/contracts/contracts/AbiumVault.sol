// SPDX-License-Identifier: MIT
// ARCHIVED. DO NOT DEPLOY. Not audited, has known problems, does not belong to the current Abium network.
// В АРХИВЕ. НЕ ИСПОЛЬЗОВАТЬ. Аудита не было, есть известные проблемы, к текущей сети Abium отношения не имеет.
// See archive/contracts/README.md
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

/// @title AbiumVault — мост между балансом на Abium Hub и родной монетой ABM в сети Abium
/// @notice Пул наград сообщества (40% эмиссии). Выводы с сайта: оператор (сервер Abium Hub) после одобрения
///         заявки администратором вызывает payout — ABM приходят на кошелёк участника, газ платит оператор.
///         Пополнения: участник вызывает deposit(accountId) с ABM — сайт зачисляет их на внутренний баланс.
///         ВНИМАНИЕ: хранит родную монету той сети, где развёрнут. Вне прежней сети Abium это не ABM.
/// @dev Защита на случай утечки ключа оператора: лимит на одну выплату и суточный лимит, пауза ролью PAUSER_ROLE,
///      отзыв роли OPERATOR_ROLE администратором. Каждая заявка (withdrawalId) оплачивается ровно один раз.
contract AbiumVault is AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    uint256 public maxPerPayout;
    uint256 public dailyLimit;
    uint256 public minDeposit;
    uint256 public currentDay;
    uint256 public paidToday;
    uint256 public totalPaid;
    uint256 public totalDeposited;

    mapping(uint256 => bool) public paid;

    event Payout(address indexed to, uint256 amount, uint256 indexed withdrawalId);
    event Deposited(address indexed from, uint256 indexed accountId, uint256 amount);
    event Funded(address indexed from, uint256 amount);
    event LimitsChanged(uint256 maxPerPayout, uint256 dailyLimit, uint256 minDeposit);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    error AlreadyPaid();
    error ZeroAmount();
    error ZeroAddress();
    error OverPayoutLimit();
    error OverDailyLimit();
    error DepositTooSmall();
    error BadAccount();

    constructor(address admin, address operator, uint256 maxPerPayout_, uint256 dailyLimit_, uint256 minDeposit_) {
        if (admin == address(0) || operator == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _grantRole(OPERATOR_ROLE, operator);
        _setLimits(maxPerPayout_, dailyLimit_, minDeposit_);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice Пополнить баланс аккаунта на Abium Hub (accountId — ID участника на сайте).
    function deposit(uint256 accountId) external payable whenNotPaused {
        if (accountId == 0) revert BadAccount();
        if (msg.value < minDeposit || msg.value == 0) revert DepositTooSmall();
        totalDeposited += msg.value;
        emit Deposited(msg.sender, accountId, msg.value);
    }

    /// @notice Выплата по одобренной заявке на вывод с сайта.
    function payout(address payable to, uint256 amount, uint256 withdrawalId) external onlyRole(OPERATOR_ROLE) whenNotPaused nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (paid[withdrawalId]) revert AlreadyPaid();
        if (amount > maxPerPayout) revert OverPayoutLimit();
        uint256 day = block.timestamp / 1 days;
        if (day != currentDay) {
            currentDay = day;
            paidToday = 0;
        }
        if (paidToday + amount > dailyLimit) revert OverDailyLimit();
        paid[withdrawalId] = true;
        paidToday += amount;
        totalPaid += amount;
        emit Payout(to, amount, withdrawalId);
        Address.sendValue(to, amount);
    }

    function setLimits(uint256 maxPerPayout_, uint256 dailyLimit_, uint256 minDeposit_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setLimits(maxPerPayout_, dailyLimit_, minDeposit_);
    }

    function withdrawTreasury(address payable to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        emit TreasuryWithdrawn(to, amount);
        Address.sendValue(to, amount);
    }

    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    function _setLimits(uint256 maxPerPayout_, uint256 dailyLimit_, uint256 minDeposit_) private {
        maxPerPayout = maxPerPayout_;
        dailyLimit = dailyLimit_;
        minDeposit = minDeposit_;
        emit LimitsChanged(maxPerPayout_, dailyLimit_, minDeposit_);
    }
}
