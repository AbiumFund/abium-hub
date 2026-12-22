// SPDX-License-Identifier: MIT
// ARCHIVED. DO NOT DEPLOY. Not audited, has known problems, does not belong to the current Abium network.
// В АРХИВЕ. НЕ ИСПОЛЬЗОВАТЬ. Аудита не было, есть известные проблемы, к текущей сети Abium отношения не имеет.
// See archive/contracts/README.md
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title ABMRewards — вывод ABM, заработанных на Abium Hub
/// @notice Сервер Abium Hub после проверки заявки подписывает ваучер EIP-712 Claim(to, amount, nonce, deadline).
///         Пользователь отправляет его сюда и получает ABM из пула контракта. Каждый nonce (= номер заявки) — один раз.
/// @dev Защита на случай утечки ключа подписанта: лимит на один ваучер и суточный лимит пула,
///      пауза ролью PAUSER_ROLE и отзыв роли SIGNER_ROLE администратором.
contract ABMRewards is EIP712, AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant SIGNER_ROLE = keccak256("SIGNER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 private constant CLAIM_TYPEHASH = keccak256("Claim(address to,uint256 amount,uint256 nonce,uint256 deadline)");

    IERC20 public immutable token;
    uint256 public maxPerClaim;
    uint256 public dailyLimit;
    uint256 public currentDay;
    uint256 public claimedToday;

    mapping(uint256 => bool) public claimed;

    event Claimed(address indexed to, uint256 amount, uint256 indexed nonce);
    event LimitsChanged(uint256 maxPerClaim, uint256 dailyLimit);
    event Withdrawn(address indexed to, uint256 amount);

    error Expired();
    error AlreadyClaimed();
    error BadSignature();
    error OverClaimLimit();
    error OverDailyLimit();
    error ZeroAddress();

    constructor(IERC20 token_, address admin, address signer, uint256 maxPerClaim_, uint256 dailyLimit_) EIP712("ABMRewards", "1") {
        if (address(token_) == address(0) || admin == address(0) || signer == address(0)) revert ZeroAddress();
        token = token_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _grantRole(SIGNER_ROLE, signer);
        maxPerClaim = maxPerClaim_;
        dailyLimit = dailyLimit_;
        emit LimitsChanged(maxPerClaim_, dailyLimit_);
    }

    function claim(address to, uint256 amount, uint256 nonce, uint256 deadline, bytes calldata signature)
        external
        whenNotPaused
        nonReentrant
    {
        if (block.timestamp > deadline) revert Expired();
        if (claimed[nonce]) revert AlreadyClaimed();
        if (amount > maxPerClaim) revert OverClaimLimit();

        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, to, amount, nonce, deadline)));
        address signer = ECDSA.recover(digest, signature);
        if (!hasRole(SIGNER_ROLE, signer)) revert BadSignature();

        uint256 day = block.timestamp / 1 days;
        if (day != currentDay) {
            currentDay = day;
            claimedToday = 0;
        }
        if (claimedToday + amount > dailyLimit) revert OverDailyLimit();
        claimedToday += amount;
        claimed[nonce] = true;

        token.safeTransfer(to, amount);
        emit Claimed(to, amount, nonce);
    }

    function setLimits(uint256 maxPerClaim_, uint256 dailyLimit_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        maxPerClaim = maxPerClaim_;
        dailyLimit = dailyLimit_;
        emit LimitsChanged(maxPerClaim_, dailyLimit_);
    }

    /// @notice Возврат остатка пула (например, при миграции на нативную сеть Abium).
    function withdraw(address to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
